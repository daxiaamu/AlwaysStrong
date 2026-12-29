#!/system/bin/sh
# matcher_sync.sh: keep in step with the Manufacturer Matcher module.
#
# A Remote Key Provisioning (RKP) keybox is provisioned for one OEM, and key
# attestation detectors compare that OEM with the phone's manufacturer. Making the
# two agree is the job of a separate module, Manufacturer Matcher
# (https://gitlab.com/Evokerr/ManufacturerMatcher). It is not bundled: changing
# the manufacturer upsets some phones (Samsung among them), so it is the user's
# choice to install it, and AlwaysStrong never writes those props itself.
#
# While it is installed this script does for it what lite_pif_sync.sh does for a
# standalone PIF: has it re-read the keybox we just changed, and lets our WebUI
# change its settings. Its own config is the only copy of them, so its page and
# ours always show the same thing. Without it only the keybox brand is read, for
# the keybox card.
#
# Usage: matcher_sync.sh [key=value]...
#   enabled=0|1  recycle_auto=0|1  manufacturer=<name, or empty to follow the keybox>
# Prints "OK <manufacturer>" when it changes what the phone reports, "OK" when the
# module is there but leaves the phone's own, and nothing when it is not active.

CONFIG_DIR="${CONFIG_DIR:-/data/adb/tricky_store}"
MODPATH="${MODPATH:-${0%/*}}"
[ -f "$MODPATH/as_store.sh" ] && . "$MODPATH/as_store.sh"

KEYBOX="$CONFIG_DIR/keybox.xml"
MM_MOD="${MM_MOD:-/data/adb/modules/manufacturer_matcher}"
MM_DIR="${MM_DATADIR:-/data/adb/manufacturer_matcher}"

# name_ok <value>: letters, digits, dot, underscore, space and hyphen, 48 at most.
name_ok() {
    case "$1" in
        "" | *[!A-Za-z0-9._\ -]* ) return 1 ;;
    esac
    [ "${#1}" -le 48 ]
}

# kb_expiry <keybox.xml>: when its first certificate runs out, as yyyymmddhhmmss in
# UTC. An RKP chain is only issued for weeks. The validity is the first pair of
# times in a certificate, stored as plain digits ending in Z after a length byte,
# so no ASN.1 parser is needed.
kb_expiry() {
    awk '/BEGIN CERTIFICATE/{c=1;b="";next} /END CERTIFICATE/{if(c)print b;c=0;next}
         c{gsub(/[^A-Za-z0-9+\/=]/,"");b=b $0}' "$1" 2>/dev/null |
    while read -r _c; do
        echo "$_c" | base64 -d 2>/dev/null | LC_ALL=C tr -c '0-9Z' '\n' |
            grep -oE '^([0-9]{14}|[0-9]{12})Z' | sed -n 2p
    done | sed -e 's/Z$//' -e 's/^[0-4][0-9]\{11\}$/20&/' -e 's/^[5-9][0-9]\{11\}$/19&/' | sort | head -1
}

# --- the keybox's brand and expiry, for the WebUI ---------------------------
# Read here (boot, Action, keybox change) and stored, never on the WebUI's open
# path. A missing parser (x86) is not the same answer as "not an RKP keybox", so
# it leaves the stored brand alone.
case "$(uname -m 2>/dev/null)" in
    aarch64)        _abi=arm64-v8a ;;
    armv7*|armv8l)  _abi=armeabi-v7a ;;
    x86_64)         _abi=x86_64 ;;
    i?86)           _abi=x86 ;;
    *)              _abi="" ;;
esac
ASF="$MODPATH/bin/$_abi/asfetch"
if [ ! -s "$KEYBOX" ]; then
    st_set kb_brand "" 2>/dev/null
    st_set kb_exp "" 2>/dev/null
elif [ -n "$_abi" ] && [ -x "$ASF" ]; then
    _brand=$("$ASF" rkp-brand "$KEYBOX" 2>/dev/null | head -1 | tr -d '\r\n')
    name_ok "$_brand" || _brand=""
    st_set kb_brand "$_brand" 2>/dev/null
    _exp=""
    [ -n "$_brand" ] && _exp=$(kb_expiry "$KEYBOX")
    st_set kb_exp "$_exp" 2>/dev/null
fi

# --- the Matcher module -----------------------------------------------------
[ -f "$MM_MOD/mmatch.sh" ] && [ ! -e "$MM_MOD/disable" ] && [ ! -e "$MM_MOD/remove" ] || exit 0

mm_state() { sed -n "s/^$1=//p" "$MM_DIR/state" 2>/dev/null | head -1 | tr -d '\r'; }
# Set one key of its config (empty = drop it) and keep every other line.
mm_set() {
    mkdir -p "$MM_DIR" 2>/dev/null
    {
        grep -v "^$1=" "$MM_DIR/config" 2>/dev/null
        if [ -n "$2" ]; then echo "$1=$2"; fi
    } > "$MM_DIR/config.as$$" 2>/dev/null &&
        chmod 600 "$MM_DIR/config.as$$" 2>/dev/null &&
        mv -f "$MM_DIR/config.as$$" "$MM_DIR/config" 2>/dev/null
}

for _arg in "$@"; do
    _v=${_arg#*=}
    case "$_arg" in
        enabled=[01] | recycle_auto=[01] | manufacturer=) mm_set "${_arg%%=*}" "$_v" ;;
        manufacturer=*) name_ok "$_v" && mm_set manufacturer "$_v" ;;
    esac
done

_before="$(mm_state applied)|$(mm_state applied_att)"
MODPATH="$MM_MOD" sh "$MM_MOD/mmatch.sh" >/dev/null 2>&1
# Its keybox watcher reopens the detectors on a new value, but finds nothing left
# to change when we got here first, so that falls to us.
if [ "$_before" != "$(mm_state applied)|$(mm_state applied_att)" ] &&
   [ "$(getprop sys.boot_completed 2>/dev/null)" = 1 ] && [ -f "$MM_MOD/recycle.sh" ]; then
    sh "$MM_MOD/recycle.sh" >/dev/null 2>&1
fi

_now=$(mm_state applied)
if [ -n "$_now" ] && [ "$_now" != "$(mm_state real_mfr)" ]; then
    echo "OK $_now"
else
    echo "OK"
fi
exit 0
