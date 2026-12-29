#!/system/bin/sh
# Re-apply the engine's STRONG spoof flags to every pif file it reads, then
# restart the Play Integrity consumers so the change takes effect immediately.
# Called from the WebUI right after the spoofProps toggle is flipped so the user
# doesn't have to press Action or wait for the hourly refresh.

case "$0" in
    */*) MODPATH=$(cd "${0%/*}" 2>/dev/null && pwd) ;;
    *)   MODPATH="$PWD" ;;
esac
[ -z "$MODPATH" ] && MODPATH="$PWD"
CONFIG_DIR=/data/adb/tricky_store

BB=""
for bb in /data/adb/ksu/bin/busybox /data/adb/magisk/busybox /data/adb/ap/bin/busybox \
          /data/adb/modules/busybox-ndk/system/*/busybox "$(command -v busybox 2>/dev/null)"; do
    [ -n "$bb" ] && [ -x "$bb" ] && BB="$bb" && break
done
SED_I="sed -i"
[ -n "$BB" ] && SED_I="$BB sed -i"
export MODPATH CONFIG_DIR SED_I

[ -f "$MODPATH/as_store.sh" ] && . "$MODPATH/as_store.sh"
[ -f "$MODPATH/engine.sh" ] || { echo "ERR: engine.sh missing"; exit 1; }
. "$MODPATH/engine.sh"

# Both branches below rewrite $CONFIG_DIR/pif.prop: engine_enforce_spoof because
# the Fork line lists it in engine_pif_targets, and lite_pif_sync.sh because it
# mirrors the standalone PIF's fingerprint into it. That is the exact file
# pif_watch.sh watches for a hand-placed fingerprint, so without a self-write
# window around them, flipping one spoof variable in the WebUI looked to the
# watcher like the user had dropped in a new pif: it ran an import and silently
# turned the automatic fingerprint off (custom_pif=1 / auto_fp=0). Raise the
# window only if nobody else already holds one (the hourly refresh and the Action
# wrap their own fingerprint work in one), and drop only a window of our own, so
# finishing here cannot cut an outer caller's window short.
_sw_mine=0
if command -v st_set >/dev/null 2>&1; then
    case "$(st_get pif_selfwrite 2>/dev/null)" in
        ''|*[!0-9]*) st_set pif_selfwrite "$(date +%s)"; _sw_mine=1 ;;
    esac
fi

# Lite line (ENGINE=none) has no bundled engine to enforce; the spoof flags live
# on the user's own standalone PIF, so push the spoof.conf overrides onto it via
# lite_pif_sync (which mirrors the fingerprint and re-asserts the flags). Every
# other line enforces on its bundled PIF.
if [ "${ENGINE:-none}" = none ]; then
    [ -f "$MODPATH/lite_pif_sync.sh" ] && sh "$MODPATH/lite_pif_sync.sh" >/dev/null 2>&1
else
    engine_enforce_spoof
    # /data/adb/pif.prop is a copy of the file just changed, and inject-s reads it first
    [ -f "$MODPATH/sync_patch.sh" ] && sh "$MODPATH/sync_patch.sh" >/dev/null 2>&1
fi

# Record the bytes we just wrote as the module's own, so the close_write event
# this pass emits is still recognised as ours after the window drops.
if command -v st_set >/dev/null 2>&1 && [ -s "$CONFIG_DIR/pif.prop" ]; then
    st_set pif_last_auto_sha "$(sha256sum "$CONFIG_DIR/pif.prop" 2>/dev/null | cut -c1-64)"
fi
[ "$_sw_mine" = 1 ] && command -v st_del >/dev/null 2>&1 && st_del pif_selfwrite
if command -v as_killpi >/dev/null 2>&1; then
    as_killpi
else
    am force-stop com.android.vending >/dev/null 2>&1
    am kill com.google.android.gms >/dev/null 2>&1
    killall -9 com.google.android.gms.unstable com.android.vending com.android.vending:background com.android.vending:quick_launch >/dev/null 2>&1
fi
echo "OK"
