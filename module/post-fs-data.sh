MODPATH="${0%/*}"
. $MODPATH/common_func.sh
# Our settings/state/logs live in one directory (as_store.sh). This is the
# earliest thing the module runs, so it is also where a pre-1.0.5 layout -
# a loose marker file per toggle - gets imported and cleared away.
[ -f "$MODPATH/as_store.sh" ] && . "$MODPATH/as_store.sh" && as_init && as_migrate
# scratch from before the reboot: a download killed mid-flight leaves its work
# directory behind, and nothing else ever cleans it up. The loop pids in state
# belong to processes that died with the last boot, and a line that outlives
# the process it names only makes a log harder to read.
[ -n "$AS_TMP" ] && rm -rf "$AS_TMP"/* 2>/dev/null
command -v st_del >/dev/null 2>&1 && {
    for _k in refresh ts_loop teesim_loop omk_loop pifwatch_pid; do st_del "$_k"; done; }

# Our PIF zygisk binary is binary-patched at build time to read its dex/config
# from /data/adb/modules/tricky_store (our module dir) instead of the upstream
# hardcoded /data/adb/modules/playintegrityfix. So there is NO separate
# playintegrityfix folder to create here — everything lives under our module.
#
# PlayIntegrityFork's common_setup.sh writes its whole list of ROM spoof toggles
# on every custom ROM. rom_spoof_block.sh below sets the same toggles, but only
# those the ROM reads, so keep the first pass from writing them: deleting them
# again afterwards leaves holes in the prop area, which detectors look for. With
# "Block ROM spoof" off as well: it would switch the ROM's spoof off again.
if [ -f "$MODPATH/common_setup.sh" ]; then
    [ -f "$MODPATH/rom_spoof_block.sh" ] && persistprop() { :; }
    . $MODPATH/common_setup.sh
    . $MODPATH/common_func.sh   # persistprop back to the real one
fi

# --- DenyList: intentionally NOT managed ---------------------------------
# We must never force "Enforce DenyList" on. With Zygisk Next / ReZygisk /
# NeoZygisk (the recommended setup) plus a hider like Shamiko, enforcement is
# meant to stay OFF — the Zygisk implementation does the hiding, and turning
# Magisk's enforcement on can actually break it. A previous version called
# `magisk --denylist enable` here, which flipped a toggle users deliberately
# keep off. Leave the user's DenyList state exactly as they set it.

# --- Security patch level (attestation + Build consistency) ---------------
# Writes /data/adb/tricky_store/security_patch.txt for the TEE attestation and
# pins ro.build.version.security_patch to match the spoofed fingerprint.
[ -f "$MODPATH/sync_patch.sh" ] && sh "$MODPATH/sync_patch.sh" boot 2>/dev/null

# --- Bootloader / verified boot props (required for STRONG, harmless if already correct) ---

# Samsung
resetprop_if_diff ro.boot.warranty_bit 0
resetprop_if_diff ro.vendor.boot.warranty_bit 0
resetprop_if_diff ro.vendor.warranty_bit 0
resetprop_if_diff ro.warranty_bit 0
resetprop_if_diff ro.boot.fmp_config 1
resetprop_if_diff ro.boot.dp_fw_check 1

# Realme
resetprop_if_diff ro.boot.realmebootstate green

# OnePlus
resetprop_if_diff ro.is_ever_orange 0

# Encryption state
resetprop_if_diff ro.crypto.state encrypted

# VBMeta integrity chain (helps some devices reach DEVICE verdict)
resetprop_if_diff ro.boot.vbmeta.hash_alg sha256
resetprop_if_diff ro.boot.vbmeta.avb_version 1.0
resetprop_if_diff ro.boot.vbmeta.invalidate_on_error yes
for p in /dev/block/by-name/vbmeta /dev/block/by-name/vbmeta_a /dev/block/bootdevice/by-name/vbmeta; do
    [ -e "$p" ] && VBMETA_BLK="$p" && break
done
if [ -n "$VBMETA_BLK" ]; then
    VBMETA_SIZE=$(blockdev --getsize64 "$VBMETA_BLK" 2>/dev/null)
    [ -n "$VBMETA_SIZE" ] && resetprop_if_diff ro.boot.vbmeta.size "$VBMETA_SIZE"
fi
# The digest itself: service.sh works it out a minute into the boot, since reading
# the partition can stall early boot on some Xiaomis, and keeps the result in
# state. Once it is known, set it here, or every app opened in that first minute
# finds it empty. A value the bootloader reports stays as it is.
case "$(resetprop ro.boot.vbmeta.digest 2>/dev/null)" in
    *[!0]*) ;;
    *)
        VBMETA_DIGEST=$(command -v st_get >/dev/null 2>&1 && st_get boot_hash | tr 'A-F' 'a-f' | tr -d ' \t\r\n')
        case "$VBMETA_DIGEST" in
            *[!0-9a-f]*) ;;
            *[!0]*) [ "${#VBMETA_DIGEST}" -eq 64 ] && resetprop -n ro.boot.vbmeta.digest "$VBMETA_DIGEST" ;;
        esac ;;
esac

# Build tags / type — all variants (system, vendor, product, system_ext, etc.)
for PROP in $(resetprop | grep -oE 'ro.*.build.tags'); do
    resetprop_if_diff $PROP release-keys
done
for PROP in $(resetprop | grep -oE 'ro.*.build.type'); do
    resetprop_if_diff $PROP user
done

resetprop_if_diff ro.adb.secure 1
if ! $SKIPDELPROP; then
    delprop_if_exist ro.boot.verifiedbooterror
    delprop_if_exist ro.boot.verifyerrorpart
fi
resetprop_if_diff ro.boot.veritymode.managed yes
resetprop_if_diff ro.debuggable 0
resetprop_if_diff ro.force.debuggable 0
resetprop_if_diff ro.secure 1

# Strip custom-ROM build leaks (LineageOS, crDroid, etc.). These props are a
# tell to PI, BUT they are also what Settings → About phone reads to show the
# ROM version. Play Integrity relies on the fingerprint / bootloader / keybox
# and the zygisk's per-process Build.* spoof — NOT on these globally-visible
# props — so deleting them device-wide buys almost no integrity while it breaks
# the ROM-version display (shows "unknown"). Preserve them by default; only
# scrub when the user opts in via the WebUI Advanced tab.
#   Opt-in:  hide_rom_markers=1 in alwaysstrong/config (WebUI Advanced tab)
if as_on hide_rom_markers; then
    # Keep ro.lineage.build.version and ro.lineage.version: the LineageOS OTA
    # Updater reads ro.lineage.build.version (Constants.PROP_BUILD_VERSION) and
    # compares it in isCompatible() / canInstall(), so deleting it blanks the ROM
    # version AND makes every OTA vanish ("no updates" / dead Install button). PI
    # never reads these props (it uses the fingerprint / bootloader / keybox and
    # the per-process Build.* spoof), so hiding them buys no integrity. Only the
    # purely cosmetic markers below, which no updater reads, are scrubbed.
    for PROP in ro.lineage.display.version \
                ro.modversion ro.cm.version \
                ro.crdroid.version ro.crdroid.display.version ro.crdroid.build.version; do
        delprop_if_exist "$PROP" 2>/dev/null || true
    done
fi

# Disable ROM-level spoof engines (PixelPropsUtils / pihooks / entryhooks)
# before GMS starts. Gated by rom_spoof_block in alwaysstrong/config.
if [ -x "$MODPATH/rom_spoof_block.sh" ]; then
    sh "$MODPATH/rom_spoof_block.sh" 2>/dev/null || true
fi

# --- Clean ROM traces (clean_rom_traces, default on) ----------------------
# A custom ROM's build name ("lineage_raphael-userdebug 16 BP2A... test-keys") is
# readable by every app as Build.DISPLAY. Show the plain build id instead, the way
# a stock build does. Nothing else is touched: the ROM version, the updater and
# the fast-charge switch read other props (see hide_rom_markers for those).
# The original is kept in state, rom_spoof_block.sh recognises ROMs by it. Not
# persistent: with the switch off, the ROM's own name is back on the next boot.
_did=$(resetprop ro.build.display.id 2>/dev/null)
_bid=$(resetprop ro.build.id 2>/dev/null)
_orig=""
if as_on clean_rom_traces && [ -n "$_bid" ] && [ "$_did" != "$_bid" ]; then
    case "$(printf '%s' "$_did" | tr 'A-Z' 'a-z')" in
        *lineage*|*crdroid*|*aospa*|*paranoid*|*pixelexperience*|*evolution*|*omnirom*|*havoc*|*resurrection*|*userdebug*|*test-keys*)
            _orig=$_did
            st_set rom_display_id "$_did"
            resetprop -n ro.build.display.id "$_bid" 2>/dev/null ;;
    esac
fi
[ -z "$_orig" ] && [ -n "$(st_get rom_display_id 2>/dev/null)" ] && st_del rom_display_id

# --- Manufacturer Matcher --------------------------------------------------
# Zygote reads the manufacturer once, right after this stage. The Matcher module
# sets it from its own post-fs-data.sh, but root managers do not promise which
# module goes first, and the value below has to be the final one.
if [ -f "$MODPATH/matcher_sync.sh" ]; then
    sh "$MODPATH/matcher_sync.sh" >/dev/null 2>&1 || true
fi
# The manufacturer Play services will name in an attestation request until the next
# boot: zygote reads it from these props right after this script and keeps it,
# however often the matcher changes the prop later. The two keymint engines refuse
# a request that differs from their own config, so they are given THIS value.
if command -v st_set >/dev/null 2>&1; then
    _v=$(getprop ro.product.manufacturer_for_attestation 2>/dev/null)
    case "$_v" in ''|unknown) _v=$(getprop ro.product.vendor.manufacturer 2>/dev/null) ;; esac
    st_set rkp_boot_att "$_v"
fi
