#!/system/bin/sh
# Import a user-supplied fingerprint into the active engine.
#
# Accepts either a pif.prop (KEY=VALUE lines) or a pif.json (flat JSON object,
# the format PlayIntegrityFix / PlayIntegrityFork ship). JSON is converted to
# KEY=VALUE prop lines, then handed to the engine adapter so it lands in the
# exact file this build's zygisk reads (pif.prop for inject-s, custom.pif.prop
# for Fork via migrate.sh) with the STRONG spoof flags applied.
#
# Usage:  sh import_pif.sh /path/to/pif.json
# Prints "OK" and exits 0 on success; prints "ERR: <reason>" and exits 1 otherwise.

case "$0" in
    */*) MODPATH=$(cd "${0%/*}" 2>/dev/null && pwd) ;;
    *)   MODPATH="$PWD" ;;
esac
[ -z "$MODPATH" ] && MODPATH="$PWD"
CONFIG_DIR=/data/adb/tricky_store
[ -f "$MODPATH/as_store.sh" ] && . "$MODPATH/as_store.sh"
export MODPATH CONFIG_DIR

SRC="$1"
[ -s "$SRC" ] || { echo "ERR: file missing or empty"; exit 1; }
[ -f "$MODPATH/engine.sh" ] || { echo "ERR: engine.sh missing — reflash module"; exit 1; }
. "$MODPATH/engine.sh"

mkdir -p "$CONFIG_DIR"
TMP=$(as_tmp import.pif.prop)

# Raise the self-write window for the whole import: engine_install_pif ends in
# engine_enforce_spoof, which rewrites EVERY prop file the engine reads, and on
# the Fork line that list includes $CONFIG_DIR/pif.prop. pif_watch.sh is watching
# exactly that file, so without the window our own enforce pass looks like a
# hand-placed fingerprint and the watcher re-imports the file we are importing.
# Only raise it if nobody else already did (the hourly refresh and the Action
# wrap their own fingerprint work in one), so finishing here cannot drop a window
# that an outer caller still needs.
AS_SW_MINE=0
if command -v st_set >/dev/null 2>&1; then
    case "$(st_get pif_selfwrite 2>/dev/null)" in
        ''|*[!0-9]*) st_set pif_selfwrite "$(date +%s)"; AS_SW_MINE=1 ;;
    esac
fi
# Drop it again on every exit path below, but only when it was ours to drop.
as_sw_done() {
    [ "$AS_SW_MINE" = 1 ] || return 0
    command -v st_del >/dev/null 2>&1 && st_del pif_selfwrite
    AS_SW_MINE=0
    return 0
}

# JSON if the first non-space byte is '{', else treat as a prop file.
FIRST=$(head -c 256 "$SRC" 2>/dev/null | tr -d ' \t\r\n' | cut -c1)
if [ "$FIRST" = "{" ]; then
    : > "$TMP"
    # "KEY":"value"  (string values, incl. FINGERPRINT / *.security_patch)
    grep -oE '"[A-Za-z0-9_.*]+"[[:space:]]*:[[:space:]]*"[^"]*"' "$SRC" | \
    while IFS= read -r pair; do
        k=$(printf '%s' "$pair" | sed -E 's/^"([^"]+)".*/\1/')
        v=$(printf '%s' "$pair" | sed -E 's/^"[^"]+"[[:space:]]*:[[:space:]]*"(.*)"$/\1/')
        printf '%s=%s\n' "$k" "$v"
    done >> "$TMP"
    # "KEY": <number|true|false>  (e.g. DEVICE_INITIAL_SDK_INT, spoofBuild)
    grep -oE '"[A-Za-z0-9_.*]+"[[:space:]]*:[[:space:]]*(true|false|[0-9]+)' "$SRC" | \
    while IFS= read -r pair; do
        k=$(printf '%s' "$pair" | sed -E 's/^"([^"]+)".*/\1/')
        v=$(printf '%s' "$pair" | sed -E 's/.*:[[:space:]]*//')
        printf '%s=%s\n' "$k" "$v"
    done >> "$TMP"
else
    cp -f "$SRC" "$TMP" 2>/dev/null
    # no newline at the end: the first line added below would be glued to the last one
    [ -z "$(tail -c 1 "$TMP" 2>/dev/null)" ] || echo >> "$TMP"
fi

# A pif can arrive in two shapes. The raw one carries the canonical Build Fields
# (FINGERPRINT=, SECURITY_PATCH=, ...). The FINISHED one, which is what the engine
# itself writes and what a user gets by exporting their working custom.pif.prop,
# can carry only the populated System Properties (ro.build.fingerprint=, ...) and
# no Build Field at all. engine_install_pif accepts that second shape verbatim,
# but everything downstream reads the Build Fields: pif_model here, SECURITY_PATCH
# in sync_patch.sh, and the seven identity keys pif_native_fetch.sh compares to
# decide whether a fetched fingerprint changed anything. Importing such a file
# used to be refused outright ("no FINGERPRINT found"), so re-importing your own
# working pif failed. Accept it, and fill each missing Build Field from its ro.*
# counterpart (or from the fingerprint string, which carries most of them), so the
# imported file is complete whichever shape it came in as.
pget() { sed -n "s/^[[:space:]]*$1=[[:space:]]*\(.*[^[:space:]]\)[[:space:]]*$/\1/p" "$TMP" 2>/dev/null | head -1; }
# One field of brand/product/device:release/id/incremental:type/tags.
fpfield() {
    # $1 = field number in the slash/colon split below
    printf '%s' "$1" | awk -F'[/:]' -v n="$2" '{ gsub(/\r/,""); print $n }'
}
if ! grep -q '^[[:space:]]*FINGERPRINT=[^[:space:]]' "$TMP" 2>/dev/null; then
    _rofp=$(pget 'ro\.build\.fingerprint')
    if [ -z "$_rofp" ]; then
        echo "ERR: no FINGERPRINT found in file"
        rm -f "$TMP"
        as_sw_done
        exit 1
    fi
    # brand/product/device:release/id/incremental:type/tags
    _f1=$(fpfield "$_rofp" 1); _f2=$(fpfield "$_rofp" 2); _f3=$(fpfield "$_rofp" 3)
    _f4=$(fpfield "$_rofp" 4); _f5=$(fpfield "$_rofp" 5); _f6=$(fpfield "$_rofp" 6)
    _f7=$(fpfield "$_rofp" 7); _f8=$(fpfield "$_rofp" 8)
    # fill KEY from the first non-empty of the ro.* property then the fingerprint
    fill() {
        _k="$1"; _ro="$2"; _fb="$3"
        grep -q "^[[:space:]]*$_k=[^[:space:]]" "$TMP" 2>/dev/null && return 0
        _v=""
        [ -n "$_ro" ] && _v=$(pget "$_ro")
        [ -z "$_v" ] && _v="$_fb"
        [ -n "$_v" ] && printf '%s=%s\n' "$_k" "$_v" >> "$TMP"
        return 0
    }
    fill FINGERPRINT ''                              "$_rofp"
    fill BRAND       'ro\.product\.brand'            "$_f1"
    fill PRODUCT     'ro\.product\.name'             "$_f2"
    fill DEVICE      'ro\.product\.device'           "$_f3"
    fill RELEASE     'ro\.build\.version\.release'    "$_f4"
    fill ID          'ro\.build\.id'                 "$_f5"
    fill INCREMENTAL 'ro\.build\.version\.incremental' "$_f6"
    fill TYPE        'ro\.build\.type'               "$_f7"
    fill TAGS        'ro\.build\.tags'               "$_f8"
    fill MODEL       'ro\.product\.model'            ""
    fill MANUFACTURER 'ro\.product\.manufacturer'    ""
    fill SECURITY_PATCH 'ro\.build\.version\.security_patch' ""
    fill DEVICE_INITIAL_SDK_INT 'ro\.product\.first_api_level' "$(pget 'ro\.board\.first_api_level')"
    # google/... fingerprints always mean Google, and MANUFACTURER feeds both the
    # WebUI's device line and the teesim/cmk/omk attested identity.
    if ! grep -q '^[[:space:]]*MANUFACTURER=[^[:space:]]' "$TMP" 2>/dev/null; then
        [ "$_f1" = google ] && printf 'MANUFACTURER=Google\n' >> "$TMP"
    fi
fi

if engine_install_pif "$TMP"; then
    # An imported fingerprint is a custom pif, the fingerprint counterpart of a
    # custom keybox: turn the auto fingerprint refresh OFF so the next boot /
    # hourly / Action pass does not fetch over it, and remember the file name so
    # the WebUI and the Action screen can show which pif is loaded.
    if command -v as_set >/dev/null 2>&1; then
        # The pif's own device identity (brand + model), shown next to the file
        # name in the WebUI and the Action — e.g. "Google Pixel 6a". MODEL keeps
        # its spaces, so grep/cut rather than word-splitting.
        _man=$(grep -m1 '^MANUFACTURER=' "$TMP" 2>/dev/null | cut -d= -f2- | tr -d '"\r')
        _mdl=$(grep -m1 '^MODEL=' "$TMP" 2>/dev/null | cut -d= -f2- | tr -d '"\r')
        case "$_mdl" in "$_man "*|"$_man") _dev="$_mdl" ;; *) _dev="$_man $_mdl" ;; esac
        _dev=$(echo "$_dev" | sed 's/^ *//;s/ *$//')
        # One config write + one state write instead of four separate setters
        # (each as_set also reseeds all AS_KEYS; batching reseeds once).
        if command -v as_set_multi >/dev/null 2>&1; then
            as_set_multi custom_pif 1 auto_fp 0
            if [ -n "$_dev" ]; then
                st_set_multi pif_name "${SRC##*/}" pif_model "$_dev"
            else
                st_set_multi pif_name "${SRC##*/}"; st_del pif_model
            fi
        else
            as_set custom_pif 1; as_set auto_fp 0
            st_set pif_name "${SRC##*/}"
            [ -n "$_dev" ] && st_set pif_model "$_dev" || st_del pif_model
        fi
    fi
    # Drop the previous auto-fetch copy: it names a different device + patch, and
    # leaving it behind would let a stale fingerprint resurface (e.g. in the RS
    # attestation's /data/adb/pif.prop). The engine's own custom.pif.prop / pif.prop
    # in the module dir is the active one from here on.
    rm -f "$CONFIG_DIR/pif.prop" 2>/dev/null
    # Persist the imported source under CONFIG_DIR (survives a module reinstall,
    # which wipes the module dir). On Fork / inject-s the active pif lives in the
    # module dir, so updating the module would otherwise lose it while custom_pif
    # stays 1 and leave the device with no spoof identity. customize.sh restores
    # this copy into the fresh module dir on the next install. Back up the source
    # (not the finished custom.pif.prop) so the restore re-runs the identical,
    # already-proven engine_install_pif path and can't hit migrate.sh's "No
    # migration required" refusal on an already-finished file.
    cp -f "$TMP" "$CONFIG_DIR/custom.pif.prop" 2>/dev/null
    [ -f "$MODPATH/sync_patch.sh" ] && sh "$MODPATH/sync_patch.sh" >/dev/null 2>&1
    # On the teesim, cmk and omk keystore engines the attested identity is baked
    # into the engine's own config (/data/adb/teesim/config.json,
    # /data/misc/keystore/omk/config.toml): regenerate it from the just-imported
    # fingerprint, or the engine keeps attesting the OLD brand/model/patch and
    # Build(new) != attest(old) drops the verdict below STRONG. No-op on the other
    # engines (every function is undefined there). Mirrors lite_pif_sync.sh.
    if [ -f "$MODPATH/attest.sh" ]; then
        . "$MODPATH/attest.sh"
        command -v teesim_gen_config >/dev/null 2>&1 && teesim_gen_config
        command -v cmk_gen_config    >/dev/null 2>&1 && cmk_gen_config
        command -v omk_gen_config    >/dev/null 2>&1 && omk_gen_config
    fi
    rm -f "$TMP"
    # Report success NOW: the fingerprint is already written + enforced, so the
    # WebUI can flip to "Applied" without waiting on the restart below. Writing to
    # a file (the WebUI redirects our stdout), echo hits it before as_killpi runs.
    echo "OK"
    # Then restart Play Store + the GMS DroidGuard so the new fingerprint takes
    # effect, and the caller no longer blocks on it. (as_killpi recycles GMS with
    # am kill, which reaches the SELinux-isolated DroidGuard sandbox that killall
    # cannot, without the am force-stop cascade that would kill the manager app.)
    if command -v as_killpi >/dev/null 2>&1; then
        as_killpi
    else
        am force-stop com.android.vending >/dev/null 2>&1
        am kill com.google.android.gms >/dev/null 2>&1
        killall -9 com.google.android.gms.unstable com.android.vending com.android.vending:background com.android.vending:quick_launch >/dev/null 2>&1
    fi
    # $CONFIG_DIR/pif.prop was removed above, so there is nothing of ours left for the
    # watcher to find. One that is there again was placed by the user meanwhile.
    as_sw_done
    exit 0
fi

echo "ERR: engine rejected the fingerprint"
rm -f "$TMP"
as_sw_done
exit 1
