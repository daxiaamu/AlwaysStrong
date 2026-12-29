#!/system/bin/sh
# AlwaysStrong — keybox auto-fetch.
#
# Downloads a base64-encoded keybox from the project's keybox mirror
# ($BASE_URL/key), hashes the downloaded bytes locally to detect whether
# anything changed since the last apply, decodes, validates that the payload
# looks like a keybox, then atomically replaces the target file. Override the
# source endpoint with the KEYBOX_BASE_URL env var.
#
# Exit codes:
#   0  keybox updated (new content written)
#   2  no change (already up to date)
#   1  fetch / verify failed (existing keybox preserved)

BASE_URL="${KEYBOX_BASE_URL:-http://evoker.qzz.io}"
KEY_URL="$BASE_URL/key"
# The list of every key, and the keys themselves, for pick_green below.
LIST_BASE="${KEYBOX_LIST_URL:-https://evoker.qzz.io}"

CONFIG_DIR=/data/adb/tricky_store
TARGET="$CONFIG_DIR/keybox.xml"
MODPATH="${MODPATH:-/data/adb/modules/tricky_store}"

log() { echo "keybox_fetch: $*"; }

# The custom-keybox switch lives in the store, and without it we cannot tell
# whether the user manages keybox.xml themselves - guessing wrong overwrites
# their file, so this fails closed rather than fetching blind.
if [ -f "$MODPATH/as_store.sh" ]; then
    . "$MODPATH/as_store.sh"
else
    log "as_store.sh missing - refusing to touch the keybox."
    exit 1
fi

# Custom-keybox mode: the user manages keybox.xml themselves via the WebUI —
# never fetch or overwrite it. (Defensive; action.sh/service.sh also gate on this.)
if as_on custom_keybox; then
    log "custom keybox active — skipping fetch."
    exit 2
fi

if [ -z "$BASE_URL" ]; then
    log "no KEYBOX_BASE_URL configured — skipping."
    exit 1
fi

# ---- Resolve tools ----
# No single downloader works on every device: busybox wget's built-in TLS
# stalls mid-stream on the keybox mirror CDN on some devices, while our bundled
# rustls fetcher (asfetch) fails to connect on others. So we try each available
# engine in turn (asfetch → busybox wget → curl → system wget) and keep the
# first that actually returns bytes — never trust one tool to always work.
SELF_DIR=$(cd "${0%/*}" 2>/dev/null && pwd)
[ -z "$SELF_DIR" ] && SELF_DIR=/data/adb/modules/tricky_store
case "$(uname -m)" in
    aarch64)        ABI=arm64-v8a ;;
    armv7*|armv8l)  ABI=armeabi-v7a ;;
    x86_64)         ABI=x86_64 ;;
    i?86)           ABI=x86 ;;
    *)              ABI="" ;;
esac
ASFETCH="$SELF_DIR/bin/$ABI/asfetch"
BB=""
for bb in /data/adb/ksu/bin/busybox /data/adb/magisk/busybox /data/adb/ap/bin/busybox \
          /data/adb/modules/busybox-ndk/system/*/busybox "$(command -v busybox 2>/dev/null)"; do
    [ -n "$bb" ] && [ -x "$bb" ] && BB="$bb" && break
done

# bounded SECS cmd... — run cmd under a hard wall-clock cap. A fetcher that
# never returns (asfetch / wget / curl stuck on a dead route, a hung DNS, a
# TLS stall) used to freeze the whole Action: status_fetch and the first-tap
# keybox fetch called it with no bound at all, so the screen sat after the last
# row with no "done" until the user gave up. Every network step now goes through
# this; the caller falls through to the next engine when the cap trips.
# toybox timeout (Android 10+) and busybox timeout both take -k; -k SIGKILLs a
# command that ignores the SIGTERM, which a `sh` waiting on a child would defer.
TO=""
if timeout -k 1 5 true >/dev/null 2>&1; then TO="timeout -k 3"
elif timeout 5 true >/dev/null 2>&1; then TO="timeout"
elif [ -n "$BB" ] && "$BB" timeout -k 1 5 true >/dev/null 2>&1; then TO="$BB timeout -k 3"
elif [ -n "$BB" ] && "$BB" timeout 5 true >/dev/null 2>&1; then TO="$BB timeout"
fi
bounded() { _bs="$1"; shift; if [ -n "$TO" ]; then $TO "$_bs" "$@"; else "$@"; fi; }

# Caps are set for "definitely dead", never for "slow": each downloader's own
# -T is an IDLE timeout (asfetch, busybox wget, wget) or is paired with a speed
# floor (curl), so a slow link that keeps delivering bytes is never cut off; the
# outer cap only backstops a process that is stuck entirely.
# run_engine NAME OUTFILE URL — one download attempt with the named engine.
# Each engine's own -T bounds one idle wait; the outer cap bounds the call.
run_engine() {
    rm -f "$2"
    case "$1" in
        asfetch) [ -n "$ABI" ] && [ -f "$ASFETCH" ] && { [ -x "$ASFETCH" ] || chmod 0755 "$ASFETCH" 2>/dev/null; } && bounded 90 "$ASFETCH" -T 15 -o "$2" "$3" 2>/dev/null ;;
        bb)      [ -n "$BB" ] && bounded 90 "$BB" wget -q -T 20 -O "$2" "$3" 2>/dev/null ;;
        curl)    command -v curl >/dev/null 2>&1 && bounded 90 curl -fsSL --connect-timeout 15 --speed-limit 1 --speed-time 20 --max-time 85 -o "$2" "$3" 2>/dev/null ;;
        wget)    command -v wget >/dev/null 2>&1 && bounded 90 wget -q -T 20 -O "$2" "$3" 2>/dev/null ;;
    esac
    [ -s "$2" ]
}

# try_fetch OUTFILE URL — try each engine until one returns a non-empty file.
# The engine that last worked is remembered (kb_engine in alwaysstrong/state)
# and tried first, so we don't burn a fetcher's full timeout on every call.
try_fetch() {
    _o="$1"; _u="$2"
    _first=$(st_get kb_engine)
    for _e in "$_first" asfetch bb curl wget; do
        [ -z "$_e" ] && continue
        if run_engine "$_e" "$_o" "$_u"; then
            [ "$_e" != "$_first" ] && st_set kb_engine "$_e"
            return 0
        fi
    done
    return 1
}

B64DEC=""
if echo dGVzdA== | base64 -d >/dev/null 2>&1; then
    B64DEC="base64 -d"
else
    for bb in /data/adb/magisk/busybox /data/adb/ksu/bin/busybox /data/adb/ap/bin/busybox; do
        if [ -x "$bb" ] && echo dGVzdA== | "$bb" base64 -d >/dev/null 2>&1; then
            B64DEC="$bb base64 -d"; break
        fi
    done
fi
[ -z "$B64DEC" ] && { log "no base64 decoder available."; exit 1; }

SHA256=""
if command -v sha256sum >/dev/null 2>&1; then
    SHA256="sha256sum"
else
    for bb in /data/adb/magisk/busybox /data/adb/ksu/bin/busybox /data/adb/ap/bin/busybox; do
        if [ -x "$bb" ] && echo x | "$bb" sha256sum >/dev/null 2>&1; then
            SHA256="$bb sha256sum"; break
        fi
    done
fi
[ -z "$SHA256" ] && { log "no sha256sum available."; exit 1; }

# ---- Fetch ----
mkdir -p "$CONFIG_DIR"
TMP=$(as_tmp "keybox.$$")
mkdir -p "$TMP"
trap 'rm -rf "$TMP"' EXIT INT TERM

try_fetch "$TMP/key" "$KEY_URL" || { log "download failed on all engines ($KEY_URL)"; exit 1; }

if [ ! -s "$TMP/key" ]; then
    log "downloaded file is empty."
    exit 1
fi

# ---- Decode ----
# Always decode the downloaded payload, regardless of cache state. That
# way we can compare the upstream XML byte-for-byte against the file
# currently on disk — which catches the "user manually swapped the
# keybox under us" case that a STATE-file-based cache would miss.
$B64DEC < "$TMP/key" > "$TMP/keybox.xml" 2>/dev/null
if [ ! -s "$TMP/keybox.xml" ]; then
    log "base64 decode produced empty output — bad payload."
    exit 1
fi
if ! head -c 4096 "$TMP/keybox.xml" | grep -q "Keybox"; then
    log "decoded payload does not look like a keybox — discarding."
    exit 1
fi
# A download cut short mid-body still decodes to a file that STARTS like a
# keybox, so the check above passes and the half file used to replace a working
# keybox.xml. Only a complete one ends with the root element's closing tag.
if ! tail -c 512 "$TMP/keybox.xml" | grep -q '</AndroidAttestation>'; then
    log "decoded keybox is incomplete (no closing tag), discarding."
    exit 1
fi

sha_of() { $SHA256 < "$1" | awk '{print tolower($1)}'; }
NEW_XML_HASH=$(sha_of "$TMP/keybox.xml")
DISK_HASH=""
[ -s "$TARGET" ] && DISK_HASH=$(sha_of "$TARGET")

# ---- Prefer a green key ----
# Google signs the boot state the provisioning phone was in into an RKP keybox, and
# Duck Detector asks for a review ("Policy-backed attestation evidence needs review")
# whenever that is not green. Play Integrity does not care, so the mirror may well
# serve an orange one while the site also lists a green one that is just as STRONG.
# When it does, that one is used instead. Off with prefer_green=0.
#   state: kb_pick     = sha256 of the green key in use (empty: none, the mirror's is)
#          kb_pick_for = sha256 of the mirror's key that was decided for
#          kb_pick_at  = when, epoch seconds
vb_of() { [ -n "$ABI" ] && [ -x "$ASFETCH" ] && "$ASFETCH" rkp-vbstate "$1" 2>/dev/null | head -1 | tr -d '\r\n'; }

# list_strong <index> <not before>: "<sha256> <file> <name>" of every key graded
# STRONG that is not revoked and still valid at <not before>, longest-lived first.
list_strong() {
    tr -d '\r\n' < "$1" | awk '{ gsub(/[{}]/,"\n&\n"); print }' | awk -v min="$2" '
        function val(k,  v) {
            if (!match(top, "\"" k "\"[ ]*:[ ]*\"[^\"]*\"")) return ""
            v=substr(top,RSTART,RLENGTH); sub(/^"[^"]*"[ ]*:[ ]*"/,"",v); sub(/"$/,"",v); return v }
        /^[{]/ { if (++d==1) top=""; next }
        /^[}]/ {
            if (d--!=1) next
            if (val("status")!="strong" || top !~ /"crl_revoked"[ ]*:[ ]*false/) next
            s=val("sha256_xml"); f=val("file"); n=val("filename"); e=substr(val("expires_at"),1,19)
            sub(/[.]xml$/,"",n)
            if (length(s)!=64 || s ~ /[^0-9a-f]/ || f !~ /^keys\/[A-Za-z0-9._-]+[.]xml$/) next
            if (n !~ /^[A-Za-z0-9._-]+$/ || length(n)>64 || e<=min) next
            print e, s, f, n
            next }
        d==1 { top=top $0 }' | sort -r | cut -d' ' -f2-
}

# Leaves the key to install in $TMP/keybox.xml and its hash in $NEW_XML_HASH.
# Anything that goes wrong leaves the mirror's own key there.
pick_green() {
    as_on prefer_green || { st_del kb_pick; return 0; }
    _vb=$(vb_of "$TMP/keybox.xml")
    # green already, not an RKP keybox, or no parser for this CPU
    case "$_vb" in ''|green) st_del kb_pick; return 0 ;; esac

    _now=$(date +%s); _pick=$(st_get kb_pick); _at=$(st_get kb_pick_at)
    case "$_at" in ''|*[!0-9]*) _at=0 ;; esac
    # Decided already: the list is 100 KB, so it is only read again when the mirror
    # moves to another key, the picked one stops being STRONG, or after six hours.
    if [ "$(st_get kb_pick_for)" = "$NEW_XML_HASH" ] &&
       [ "$_now" -ge "$_at" ] && [ $((_now - _at)) -lt 21600 ]; then
        [ -n "$_pick" ] || return 0
        case "$(st_get status_last)" in
            *🔴*) ;;
            *) if [ "$DISK_HASH" = "$_pick" ]; then
                   NEW_XML_HASH="$_pick"; cp -f "$TARGET" "$TMP/keybox.xml"; return 0
               fi ;;
        esac
    fi

    _for="$NEW_XML_HASH"
    # A day of life at least, or it would be replaced again right away.
    _min=$(date -u -d "@$((_now + 86400))" +%Y-%m-%dT%H:%M:%S 2>/dev/null)
    [ -n "$_min" ] || _min=$(date -u +%Y-%m-%dT%H:%M:%S)
    _got=""
    if try_fetch "$TMP/list" "$LIST_BASE/keys.json" && tail -c 8 "$TMP/list" | grep -q ']'; then
        list_strong "$TMP/list" "$_min" | head -12 > "$TMP/strong"
        while read -r _s _f _n; do
            if [ "$_s" = "$DISK_HASH" ]; then cp -f "$TARGET" "$TMP/cand"
            else try_fetch "$TMP/cand" "$LIST_BASE/$_f" < /dev/null || continue; fi
            [ "$(sha_of "$TMP/cand")" = "$_s" ] || continue
            tail -c 512 "$TMP/cand" | grep -q '</AndroidAttestation>' || continue
            [ "$(vb_of "$TMP/cand")" = green ] || continue
            _got="$_s"; break
        done < "$TMP/strong"
    elif [ -n "$_pick" ] && [ "$DISK_HASH" = "$_pick" ]; then
        # the list did not come through: keep the key in use and ask next time
        NEW_XML_HASH="$_pick"; cp -f "$TARGET" "$TMP/keybox.xml"; return 0
    else
        return 0
    fi
    if [ -n "$_got" ]; then
        mv -f "$TMP/cand" "$TMP/keybox.xml"; NEW_XML_HASH="$_got"
        st_set_multi kb_server_name "$_n" kb_server_sha "$_got"
        log "the mirror's key is $_vb, using $_n (green) instead."
    fi
    st_set_multi kb_pick "$_got" kb_pick_for "$_for" kb_pick_at "$_now"
}
pick_green

# kb_name: record the name the server gave this keybox (evokerrkey75), for the
# Action and the WebUI's keybox card. $BASE_URL/key says nothing about the name,
# meta.json does, together with the keybox's hash: a name is only taken when that
# is the hash of the file we have, and is dropped when it belonged to another one.
# Asked once per keybox. Best effort: without an answer there is simply no name.
kb_name() {
    [ "$(st_get kb_server_sha)" = "$NEW_XML_HASH" ] && [ -n "$(st_get kb_server_name)" ] && return 0
    st_del kb_server_name
    try_fetch "$TMP/meta.json" "$BASE_URL/meta.json" 2>/dev/null || return 0
    grep -qi "\"sha256_xml\"[[:space:]]*:[[:space:]]*\"$NEW_XML_HASH\"" "$TMP/meta.json" || return 0
    _srvname=$(sed -n 's/.*"filename"[[:space:]]*:[[:space:]]*"\([^"]*\)\.xml".*/\1/p' \
                   "$TMP/meta.json" 2>/dev/null | head -1)
    case "$_srvname" in
        ''|*[!A-Za-z0-9._-]*) : ;;
        *) [ "${#_srvname}" -le 64 ] && st_set_multi kb_server_name "$_srvname" kb_server_sha "$NEW_XML_HASH" ;;
    esac
}

# Keep a copy of the automatic keybox: a custom one takes its place in $TARGET, and
# switching that off puts the copy back at once, offline too, instead of leaving the
# device without a key for as long as the download takes.
# From the checked download, not from $TARGET, which may be the user's own by now.
kb_save() {
    [ "$(sha_of "$AS_KB_SAVED" 2>/dev/null)" = "$NEW_XML_HASH" ] && return 0
    ( umask 077; cp -f "$TMP/keybox.xml" "$AS_KB_SAVED.new" ) 2>/dev/null
    if [ "$(sha_of "$AS_KB_SAVED.new" 2>/dev/null)" = "$NEW_XML_HASH" ]; then
        chmod 600 "$AS_KB_SAVED.new" && mv -f "$AS_KB_SAVED.new" "$AS_KB_SAVED"
    else
        rm -f "$AS_KB_SAVED.new"
    fi
}

# ---- Change detection (compare actual on-disk XML, not a side-state) ---
if [ -n "$DISK_HASH" ] && [ "$DISK_HASH" = "$NEW_XML_HASH" ]; then
    log "already up to date."
    kb_save
    as_on custom_keybox || st_del keybox_name      # the name of a file that is gone
    kb_name
    exit 2
fi

# ---- Atomic replace ----
# Imported while this was downloading: the user's own keybox stays.
kb_save
_kv_lock "$AS_KB_LOCK"
if as_on custom_keybox; then
    _kv_unlock "$AS_KB_LOCK"
    log "custom keybox set meanwhile, leaving it alone."
    exit 2
fi

mv -f "$TMP/keybox.xml" "$TARGET" || { _kv_unlock "$AS_KB_LOCK"; log "mv to $TARGET failed."; exit 1; }
chmod 600 "$TARGET"
st_del keybox_name      # that was the file this one replaces
_kv_unlock "$AS_KB_LOCK"
log "$TARGET updated ($(wc -c < "$TARGET") bytes)."

kb_name

# Tell the attestation engine the keybox changed. TEESimulator-RS and
# TrickyStoreOSS watch this directory themselves; JingMatrix TEESimulator only
# watches /data/adb/teesim, where our keybox is a symlink into here, and inotify
# never sees a write to a symlink's target — its adapter rewrites config.json so
# the daemon re-reads the keybox. No-op on the other engines. Subshell so the
# adapter's variables don't leak into this script.
_md=$(cd "${0%/*}" 2>/dev/null && pwd)
[ -f "$_md/attest.sh" ] || _md=/data/adb/modules/tricky_store
if [ -f "$_md/attest.sh" ]; then
    ( MODPATH="$_md"; . "$_md/attest.sh" 2>/dev/null
      command -v attest_notify >/dev/null 2>&1 && attest_notify ) >/dev/null 2>&1
fi
# A new keybox can carry a different RKP brand: note it, and let the Manufacturer
# Matcher module follow it when it is installed.
[ -f "$_md/matcher_sync.sh" ] && MODPATH="$_md" sh "$_md/matcher_sync.sh" >/dev/null 2>&1
exit 0
