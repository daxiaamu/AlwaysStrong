#!/system/bin/sh
# AlwaysStrong uninstall — clean every artifact we created.

MODDIR=${0%/*}
CONFIG_DIR=/data/adb/tricky_store

# Kill all running module processes (both attestation engines)
for proc in TEESimulator supervisor daemon TrickyStoreOSS; do
    for pid in $(pidof "$proc" 2>/dev/null); do
        kill -9 "$pid" 2>/dev/null
    done
done
pkill -SIGKILL -f TEESimulator 2>/dev/null || true
pkill -SIGKILL -f org.matrix.TEESimulator 2>/dev/null || true
pkill -SIGKILL -f io.github.beakthoven.TrickyStoreOSS 2>/dev/null || true

# Kill GMS + Vending so they reload without our hooks. Vending takes a full
# force-stop (contained, clears its children). GMS takes am kill, not force-stop:
# both route through system_server so they reach the SELinux-isolated DroidGuard
# sandbox that killall cannot (killall still runs after, for ROMs where am fails),
# but force-stopping GMS would cascade through the
# package dependency graph and tear down the manager app mid-uninstall.
am force-stop com.android.vending >/dev/null 2>&1
am kill com.google.android.gms >/dev/null 2>&1
killall -9 com.google.android.gms.unstable com.android.vending com.android.vending:background com.android.vending:quick_launch >/dev/null 2>&1

# Remove the DenyList entries we added (entries only, never the enforcement
# toggle). Only on Magisk; rm by package drops all of that package's processes.
if command -v magisk >/dev/null 2>&1; then
    for p in com.android.vending com.google.android.gms com.google.android.gsf \
             com.google.android.gm com.anu.developers3k.rootchecker \
             gr.nikolasspyr.integritycheck io.github.vvb2060.keyattestation; do
        magisk --denylist rm "$p" >/dev/null 2>&1
    done
fi

# Give the ROM its own spoof engines back: the persist props rom_spoof_block.sh
# forced, and the ProjectInfinity-X Settings.Secure config it cleared. The script
# owns the one list of what it changed, so the revert lives there too. It must
# run BEFORE the directory is removed below: the Settings.Secure backups are in
# it, and the revert moves them out first when it has to finish after boot (a
# root manager runs this script at early boot, before `settings` works).
[ -f "$MODDIR/rom_spoof_block.sh" ] && MODPATH="$MODDIR" sh "$MODDIR/rom_spoof_block.sh" revert 2>/dev/null

# Magisk's root message for the KsuWebUI app, if we had turned it off
if [ -f "$MODDIR/as_store.sh" ]; then
    ( . "$MODDIR/as_store.sh"; as_on hide_webui_notice && as_webui_notice 1 ) 2>/dev/null
fi

# The user's own keybox, put aside while the custom keybox is off, is in the directory
# removed next, and this may be the only copy.
_own="$CONFIG_DIR/alwaysstrong/custom_keybox.xml"
if [ -s "$_own" ]; then
    _to="$CONFIG_DIR/custom_keybox.xml"; _i=1
    while [ -e "$_to" ] && ! cmp -s "$_own" "$_to"; do _to="$CONFIG_DIR/custom_keybox_$_i.xml"; _i=$((_i + 1)); done
    mv -f "$_own" "$_to"
fi

# The recovery folders service.sh moved off /sdcard go back. This runs at early boot,
# /sdcard comes with the first unlock.
if ls -d /data/adb/.moved_folders/* /data/adb/.recovery_backup_* 2>/dev/null | grep -q .; then
    {
        _i=0; while [ ! -d /sdcard/Android ] && [ "$_i" -lt 720 ]; do sleep 5; _i=$((_i + 1)); done
        for _rb in /data/adb/.moved_folders/* /data/adb/.recovery_backup_*; do
            [ -d "$_rb" ] && [ -d /sdcard/Android ] || continue
            _n=${_rb##*/}; _n=${_n#.recovery_backup_}; _to="/sdcard/$_n"; _i=1
            while [ -e "$_to" ]; do _i=$((_i + 1)); _to="/sdcard/${_n}_$_i"; done
            mv "$_rb" "$_to" 2>/dev/null
        done
        rmdir /data/adb/.moved_folders
    } >/dev/null 2>&1 &
fi

# Our settings, state and logs (one directory since 1.0.5)
rm -rf "$CONFIG_DIR/alwaysstrong"

# Wipe TEESimulator runtime state
rm -rf "$CONFIG_DIR/persistent_keys"
rm -f "$CONFIG_DIR/tee_status.txt"
rm -f "$CONFIG_DIR/boot_hash.bin" "$CONFIG_DIR/boot_key.bin"

# JingMatrix TEESimulator data dir: drop the config, the root-of-trust override
# and the harvested record we generated so a reinstall (or a switch to another
# engine) starts clean and re-harvests instead of reusing a stale zeroed key.
# keybox.xml there is a symlink into tricky_store and is left alone.
rm -f /data/adb/teesim/config.json /data/adb/teesim/overrides.json \
      /data/adb/teesim/harvested.json 2>/dev/null

# Global PIF prop we dropped for the TEE PatchLevelManager (sync_patch.sh). Next to a
# standalone inject-s (Lite) it is that module's.
[ "$(sh "$MODDIR/lite_pif_sync.sh" --detect 2>/dev/null)" = inject ] || rm -f /data/adb/pif.prop

# A stale playintegrityfix folder from a very old shim-based AlwaysStrong build
# can be cleaned up here — but this exact path is ALSO where a user's OWN
# standalone PlayIntegrityFork / Fix inject-s lives (the module id is shared, and
# the "Lite" line depends on that separate module). Never delete the user's real
# module on uninstall: on the Lite line (ENGINE=none) the folder is always theirs,
# and on any line a folder whose module.prop identifies a real Fork / Fix inject-s
# / id-squatting keystore toolkit is theirs too. Only remove a folder that is clearly not a live
# third-party module (a true leftover shim with no recognizable module.prop).
PIF_MOD=/data/adb/modules/playintegrityfix
if [ -d "$PIF_MOD" ]; then
    keep_pif=0
    [ -f "$MODDIR/engine.sh" ] && grep -q '^ENGINE=none' "$MODDIR/engine.sh" 2>/dev/null && keep_pif=1
    if [ "$keep_pif" = 0 ] && [ -f "$PIF_MOD/module.prop" ]; then
        grep -qiE 'Fork|osm0sis|PlayIntegrityFix|inject|chiteroman|KOWX712|MeowDump|ntegrity.?[Bb]ox|webuiIcon' \
            "$PIF_MOD/module.prop" 2>/dev/null && keep_pif=1
    fi
    [ "$keep_pif" = 0 ] && rm -rf "$PIF_MOD" 2>/dev/null
fi

# Keep keybox.xml and security_patch.txt — user may want them for reinstall.
