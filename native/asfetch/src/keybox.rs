// asfetch rkp-brand <keybox.xml>
// asfetch rkp-vbstate <keybox.xml>
//
// Prints the manufacturer/brand carried by an RKP (Remote Key Provisioning) keybox:
// the text value at CBOR integer key 3 inside the cert extension with OID
// 1.3.6.1.4.1.11129.2.1.30 ("RKP Provisioning Information"). Exit 0 and print
// the value when an RKP keybox with a manufacturer is found; exit 1 and print
// nothing otherwise (no RKP extension, or the extension carries no key 3).
//
// rkp-vbstate does the same for key 8, the verified boot state the device was in
// when Google provisioned the keybox ("green", "orange"). It is signed into the
// certificate, and Duck Detector asks for a review of anything but green.
//
// Why a native parser instead of the shell `awk|base64|od` pipeline the
// RKP-Mfr-Auto-Match module uses: that pipeline needs busybox awk/base64/od and
// is fragile across toybox builds. asfetch already ships on every arm device,
// so the module calls this instead. The algorithm mirrors that module's awk
// (same OID bytes, same BOOLEAN/OCTET-STRING skip, same minimal CBOR walk).

use std::fs;

// OID 1.3.6.1.4.1.11129.2.1.30, DER-encoded (tag 0x06, len 0x0A, then body).
const RKP_OID: [u8; 12] = [0x06, 0x0A, 0x2B, 0x06, 0x01, 0x04, 0x01, 0xD6, 0x79, 0x02, 0x01, 0x1E];

// A minimal CBOR cursor over a byte slice, enough to read unsigned ints and
// text strings and to skip any other item. Not a general CBOR decoder.
struct Cbor<'a> {
    b: &'a [u8],
    pos: usize,
}

// How deep items may be nested. The real thing goes two levels; a crafted file
// must not run the stack out.
const MAX_DEPTH: u8 = 16;

impl<'a> Cbor<'a> {
    // The unsigned value encoded by additional-info `ai`, consuming the
    // following 0/1/2/4/8 length bytes. None on a reserved/indefinite form or
    // on truncation.
    fn read_uint(&mut self, ai: u8) -> Option<u64> {
        let n = match ai {
            0..=23 => return Some(ai as u64),
            24 => 1,
            25 => 2,
            26 => 4,
            27 => 8,
            _ => return None,
        };
        if n > self.b.len() - self.pos {
            return None;
        }
        let mut v: u64 = 0;
        for _ in 0..n {
            v = (v << 8) | self.b[self.pos] as u64;
            self.pos += 1;
        }
        Some(v)
    }

    // Skip exactly one CBOR data item. false on malformed/truncated input.
    fn skip(&mut self) -> bool {
        self.skip_at(0)
    }

    fn skip_at(&mut self, depth: u8) -> bool {
        if depth > MAX_DEPTH || self.pos >= self.b.len() {
            return false;
        }
        let ib = self.b[self.pos];
        self.pos += 1;
        let mt = ib >> 5;
        let ai = ib & 0x1f;
        match mt {
            0 | 1 => self.read_uint(ai).is_some(), // uint / negative
            2 | 3 => match self.read_uint(ai) {
                // byte / text string: skip `len` bytes
                Some(len) => self.bump(len),
                None => false,
            },
            4 => match self.read_uint(ai) {
                // array: skip `len` items
                Some(len) => (0..len).all(|_| self.skip_at(depth + 1)),
                None => false,
            },
            5 => match self.read_uint(ai) {
                // map: skip `len` key/value pairs
                Some(len) => (0..len).all(|_| self.skip_at(depth + 1) && self.skip_at(depth + 1)),
                None => false,
            },
            6 => self.read_uint(ai).is_some() && self.skip_at(depth + 1), // tag + content
            7 => match ai {
                // simple / float
                0..=23 => true,
                24 => self.bump(1),
                25 => self.bump(2),
                26 => self.bump(4),
                27 => self.bump(8),
                _ => false,
            },
            _ => false,
        }
    }

    // Compared as u64 against what is left: `pos + n` could wrap around.
    fn bump(&mut self, n: u64) -> bool {
        if n > (self.b.len() - self.pos) as u64 {
            return false;
        }
        self.pos += n as usize;
        true
    }
}

const KEY_MANUFACTURER: u64 = 3;
const KEY_VB_STATE: u64 = 8;

// Given a DER cert, find the RKP OID and return the text value at CBOR key `want`.
fn text_from_cert(der: &[u8], want: u64) -> Option<String> {
    let mut i = 0usize;
    // leave room for the 12 OID bytes
    while i + 12 <= der.len() {
        if der[i..i + 12] != RKP_OID {
            i += 1;
            continue;
        }
        // The extension's value follows the OID: an optional BOOLEAN `critical`
        // (01 01 xx), then an OCTET STRING (04) whose content is the CBOR, which
        // some encoders double-wrap in a second OCTET STRING.
        let mut pos = i + 12;
        if pos + 1 < der.len() && der[pos] == 0x01 && der[pos + 1] == 0x01 {
            pos += 3;
        }
        if pos >= der.len() || der[pos] != 0x04 {
            i += 1;
            continue;
        }
        pos += 1;
        if pos >= der.len() {
            i += 1;
            continue;
        }
        // DER length byte: short form is the length itself; long form (>=0x80)
        // is followed by (lb-0x80) length bytes, which we skip over.
        let lb = der[pos] as usize;
        pos += 1;
        if lb >= 0x80 {
            pos += lb - 0x80;
        }
        if pos < der.len() && der[pos] == 0x04 {
            // inner OCTET STRING wrapper
            pos += 1;
            if pos >= der.len() {
                i += 1;
                continue;
            }
            let lb2 = der[pos] as usize;
            pos += 1;
            if lb2 >= 0x80 {
                pos += lb2 - 0x80;
            }
        }
        if pos >= der.len() {
            i += 1;
            continue;
        }
        // Expect a CBOR map.
        let ib = der[pos];
        pos += 1;
        if ib >> 5 != 5 {
            i += 1;
            continue;
        }
        let mut c = Cbor { b: der, pos };
        let pairs = match c.read_uint(ib & 0x1f) {
            Some(n) => n,
            None => {
                i += 1;
                continue;
            }
        };
        for _ in 0..pairs {
            if c.pos >= der.len() {
                break;
            }
            let kib = der[c.pos];
            c.pos += 1;
            if kib >> 5 == 0 {
                // unsigned integer key
                let key = match c.read_uint(kib & 0x1f) {
                    Some(k) => k,
                    None => break,
                };
                if key == want {
                    if c.pos >= der.len() {
                        break;
                    }
                    let vib = der[c.pos];
                    c.pos += 1;
                    if vib >> 5 == 3 {
                        // text string
                        if let Some(vlen) = c.read_uint(vib & 0x1f) {
                            if vlen > 0 && vlen <= (der.len() - c.pos) as u64 {
                                let vlen = vlen as usize;
                                let s = String::from_utf8_lossy(&der[c.pos..c.pos + vlen])
                                    .into_owned();
                                return Some(s);
                            }
                        }
                    }
                    break;
                } else if !c.skip() {
                    break;
                }
            } else {
                // non-integer key: step back and skip key + value
                c.pos -= 1;
                if !c.skip() || !c.skip() {
                    break;
                }
            }
        }
        i += 1;
    }
    None
}

// Pull every base64 PEM certificate body out of the keybox text.
fn pem_certs(text: &str) -> Vec<Vec<u8>> {
    const BEGIN: &str = "-----BEGIN CERTIFICATE-----";
    const END: &str = "-----END CERTIFICATE-----";
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(b) = rest.find(BEGIN) {
        let after = &rest[b + BEGIN.len()..];
        let Some(e) = after.find(END) else { break };
        let body: String = after[..e].chars().filter(|c| !c.is_whitespace()).collect();
        if let Some(der) = b64_decode(&body) {
            out.push(der);
        }
        rest = &after[e + END.len()..];
    }
    out
}

// Standard base64 decode (ignores padding/whitespace already stripped).
fn b64_decode(s: &str) -> Option<Vec<u8>> {
    fn val(c: u8) -> Option<u8> {
        match c {
            b'A'..=b'Z' => Some(c - b'A'),
            b'a'..=b'z' => Some(c - b'a' + 26),
            b'0'..=b'9' => Some(c - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let mut out = Vec::new();
    let mut acc: u32 = 0;
    let mut bits = 0;
    for &c in s.as_bytes() {
        if c == b'=' {
            break;
        }
        let v = val(c)? as u32;
        acc = (acc << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    Some(out)
}

pub fn run_brand(args: &[String]) -> i32 {
    run("rkp-brand", KEY_MANUFACTURER, args)
}

pub fn run_vbstate(args: &[String]) -> i32 {
    run("rkp-vbstate", KEY_VB_STATE, args)
}

fn run(cmd: &str, want: u64, args: &[String]) -> i32 {
    let Some(path) = args.first() else {
        eprintln!("usage: asfetch {cmd} <keybox.xml>");
        return 2;
    };
    let Ok(bytes) = fs::read(path) else {
        return 1;
    };
    let text = String::from_utf8_lossy(&bytes);
    for der in pem_certs(&text) {
        if let Some(text) = text_from_cert(&der, want) {
            let m = text.trim();
            if !m.is_empty() {
                println!("{m}");
                return 0;
            }
        }
    }
    1
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mfr_from_cert(der: &[u8]) -> Option<String> {
        text_from_cert(der, KEY_MANUFACTURER)
    }

    // Build a DER blob: some prefix, the RKP OID, a BOOLEAN, an OCTET STRING
    // wrapping CBOR {3: <mfr>, 1: 2}.
    fn cert_with_mfr(mfr: &str) -> Vec<u8> {
        let mut cbor = vec![0xA2]; // map, 2 pairs
        cbor.push(0x01); // key 1
        cbor.push(0x02); // value 2 (uint)
        cbor.push(0x03); // key 3
        let mb = mfr.as_bytes();
        cbor.push(0x60 | mb.len() as u8); // text string, short len
        cbor.extend_from_slice(mb);

        let mut der = vec![0x30, 0x82, 0x00, 0x00]; // noise prefix
        der.extend_from_slice(&RKP_OID);
        der.extend_from_slice(&[0x01, 0x01, 0xFF]); // BOOLEAN critical
        der.push(0x04); // OCTET STRING
        der.push(cbor.len() as u8);
        der.extend_from_slice(&cbor);
        der.extend_from_slice(&[0x00, 0x00]); // trailing noise
        der
    }

    #[test]
    fn finds_manufacturer_key_3() {
        assert_eq!(mfr_from_cert(&cert_with_mfr("nubia")).as_deref(), Some("nubia"));
        assert_eq!(mfr_from_cert(&cert_with_mfr("Google")).as_deref(), Some("Google"));
    }

    // {1: 1, 3: "Xiaomi", 5: {1: "APPROVED", 6: "TABLET"}, 7: 20260401, 8: <state>},
    // the shape Google issues: the nested map has to be skipped to reach key 8.
    fn full_cert(state: &str) -> Vec<u8> {
        let mut cbor = vec![0xA5, 0x01, 0x01, 0x03, 0x66];
        cbor.extend_from_slice(b"Xiaomi");
        cbor.extend_from_slice(&[0x05, 0xA2, 0x01, 0x68]);
        cbor.extend_from_slice(b"APPROVED");
        cbor.extend_from_slice(&[0x06, 0x66]);
        cbor.extend_from_slice(b"TABLET");
        cbor.extend_from_slice(&[0x07, 0x1A, 0x01, 0x35, 0x27, 0x91, 0x08]);
        cbor.push(0x60 | state.len() as u8);
        cbor.extend_from_slice(state.as_bytes());
        let mut der = vec![0x30, 0x00];
        der.extend_from_slice(&RKP_OID);
        der.extend_from_slice(&[0x04, cbor.len() as u8]);
        der.extend_from_slice(&cbor);
        der
    }

    #[test]
    fn finds_vb_state_key_8() {
        for s in ["green", "orange"] {
            assert_eq!(text_from_cert(&full_cert(s), KEY_VB_STATE).as_deref(), Some(s));
        }
        assert_eq!(mfr_from_cert(&full_cert("green")).as_deref(), Some("Xiaomi"));
        // provisioned without a state
        assert_eq!(text_from_cert(&cert_with_mfr("nubia"), KEY_VB_STATE), None);
    }

    // The CBOR is somebody else's: none of these may panic, loop or overflow.
    #[test]
    fn survives_crafted_cbor() {
        let wrap = |cbor: &[u8]| {
            let mut der = RKP_OID.to_vec();
            der.extend_from_slice(&[0x04, 0x20]);
            der.extend_from_slice(cbor);
            der
        };
        let huge = [0xFF; 8];
        for head in [&[0xA1, 0x03, 0x7B][..], &[0xA2, 0x01, 0x5B][..], &[0xA2, 0x01, 0x9B][..], &[0xBB][..]] {
            let mut c = head.to_vec();
            c.extend_from_slice(&huge);
            c.extend_from_slice(&[0x01; 8]);
            assert_eq!(mfr_from_cert(&wrap(&c)), None);
        }
        // a byte string whose length would step the cursor back
        assert_eq!(mfr_from_cert(&wrap(&[0xA2, 0x01, 0x5B, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xF5])), None);
        let mut deep = vec![0xA2, 0x01];
        deep.extend(std::iter::repeat(0x81).take(200_000));
        assert_eq!(mfr_from_cert(&wrap(&deep)), None);
    }

    #[test]
    fn none_without_the_oid() {
        let der = vec![0x30, 0x82, 0x03, 0x04, 0x05, 0x06, 0x07];
        assert_eq!(mfr_from_cert(&der), None);
    }

    #[test]
    fn none_when_map_has_no_key_3() {
        // RKP OID present but the map only carries key 1
        let mut der = vec![0x30, 0x00];
        der.extend_from_slice(&RKP_OID);
        der.extend_from_slice(&[0x01, 0x01, 0xFF, 0x04, 0x02, 0xA1, 0x01]); // {1: ...} truncated-ish
        // map says 1 pair: key 1 (uint), then the value, a uint 2
        der.push(0x02);
        assert_eq!(mfr_from_cert(&der), None);
    }

    #[test]
    fn b64_roundtrip() {
        assert_eq!(b64_decode("aGVsbG8="), Some(b"hello".to_vec()));
        assert_eq!(b64_decode("Zm9vYmFy"), Some(b"foobar".to_vec()));
    }

    #[test]
    fn extracts_pem_blocks() {
        let xml = "<Certificate>-----BEGIN CERTIFICATE-----\naGVsbG8=\n-----END CERTIFICATE-----</Certificate>";
        let certs = pem_certs(xml);
        assert_eq!(certs.len(), 1);
        assert_eq!(certs[0], b"hello");
    }
}
