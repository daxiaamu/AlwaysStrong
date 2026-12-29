#!/system/bin/sh
MODDIR="${0%/*}"
MODPATH="$MODDIR"
cd "$MODDIR"

# Probe in a subshell first: under mksh / toybox sh the option is unknown and a
# bare `set +o standalone` is a fatal special-builtin error (see action.sh).
(set +o standalone) 2>/dev/null && set +o standalone
unset ASH_STANDALONE

[ -f "$MODDIR/common_func.sh" ] && . "$MODDIR/common_func.sh"
# Settings, state and logs: one directory, one key=value file (see as_store.sh).
[ -f "$MODDIR/as_store.sh" ] && . "$MODDIR/as_store.sh"
# A redirect into an unset $AS_LOGS would write to the filesystem root, so the
# path is pinned here even in the impossible case that the file is missing.
: "${AS_LOGS:=/data/adb/tricky_store/alwaysstrong/logs}"
mkdir -p "$AS_LOGS" 2>/dev/null

# --- Play Integrity engine adapter ---
# Which prop file the zygisk reads, and what its spoof flags are called, is all
# that differs between the two builds. engine.sh owns it; everything below is
# identical in both.
CONFIG_DIR=/data/adb/tricky_store
if [ -f "$MODDIR/engine.sh" ]; then
    . "$MODDIR/engine.sh"
else
    log -t "AlwaysStrong" "engine.sh missing — no fingerprint handling this boot"
    engine_autopif()       { return 1; }
    engine_install_pif()   { return 1; }
    engine_enforce_spoof() { return 0; }
    ENGINE=none
fi

# --- Attestation engine adapter (TEESimulator-RS | TrickyStoreOSS) -----------
# build.sh overlays exactly one attest.sh; the daemon start/liveness below go
# through it. Fall back to the TEESimulator pattern if it is somehow missing.
if [ -f "$MODDIR/attest.sh" ]; then
    . "$MODDIR/attest.sh"
else
    attest_early() { return 1; }
    attest_start() { "$MODDIR/supervisor" "$MODDIR/daemon" "$MODDIR" & }
    attest_alive() { pidof TEESimulator >/dev/null 2>&1 || pidof daemon >/dev/null 2>&1; }
fi

# Engines that hijack keystore2 (TrickyStoreOSS) must start at the service stage,
# before sys.boot_completed — a late start misses the injection window and the
# daemon crash-loops with EBADF. Engines that don't (TEESimulator) return false
# here and are started after the boot-completed wait below.
#
# TrickyStoreOSS reads the verified-boot state when building the attestation
# rootOfTrust. The lock-state props are otherwise only asserted in the late
# block below (after boot_completed), so an early start could read the raw
# ORANGE/unlocked values. Pin the rootOfTrust-relevant props here first so the
# daemon reads green/locked; the late block re-asserts them for OEMs that reset
# them during boot.
if attest_early 2>/dev/null; then
    resetprop_if_diff ro.boot.verifiedbootstate green
    resetprop_if_diff vendor.boot.verifiedbootstate green
    resetprop_if_diff ro.boot.vbmeta.device_state locked
    resetprop_if_diff vendor.boot.vbmeta.device_state locked
    resetprop_if_diff ro.boot.flash.locked 1
    resetprop_if_diff ro.secureboot.lockstate locked
    resetprop_if_diff ro.boot.veritymode enforcing
    resetprop_if_diff vendor.boot.veritymode enforcing
    attest_start
fi

# --- Recovery mode guard ---
resetprop_if_match ro.boot.mode recovery unknown
resetprop_if_match ro.bootmode recovery unknown
resetprop_if_match ro.boot.bootmode recovery unknown
resetprop_if_match vendor.boot.mode recovery unknown
resetprop_if_match vendor.boot.bootmode recovery unknown

# --- SELinux enforcement ---
resetprop_if_diff ro.boot.selinux enforcing
if ! ${SKIPDELPROP:-false}; then
    delprop_if_exist ro.build.selinux 2>/dev/null || true
fi
if [ "$(toybox cat /sys/fs/selinux/enforce 2>/dev/null)" = "0" ]; then
    chmod 640 /sys/fs/selinux/enforce
    chmod 440 /sys/fs/selinux/policy
fi

# --- Late properties (after boot_completed) — required for some OEMs ---
{
until [ "$(getprop sys.boot_completed)" = "1" ]; do sleep 1; done

# Verified-boot / bootloader-lock fingerprint
resetprop_if_diff ro.secureboot.lockstate locked
resetprop_if_diff ro.boot.flash.locked 1
resetprop_if_diff ro.boot.realme.lockstate 1
resetprop_if_diff ro.boot.vbmeta.device_state locked
resetprop_if_diff vendor.boot.verifiedbootstate green
resetprop_if_diff ro.boot.verifiedbootstate green
resetprop_if_diff ro.boot.veritymode enforcing
resetprop_if_diff vendor.boot.veritymode enforcing
resetprop_if_diff vendor.boot.vbmeta.device_state locked
resetprop_if_diff sys.oem_unlock_allowed 0
resetprop_if_diff ro.boot.warranty_bit 0
resetprop_if_diff ro.warranty_bit 0
resetprop_if_diff ro.secure 1
resetprop_if_diff ro.debuggable 0
resetprop_if_diff ro.adb.secure 1
resetprop_if_diff service.adb.root 0
resetprop_if_diff ro.boot.vbmeta.invalidate_on_error yes

# --- LineageOS prop scrub (hide derivative-ROM markers from PI checks) ---
# Low-risk cosmetic strips (vendor name prefix, Aperture camera package list)
# run always — they don't affect any Settings UI. The riskier deletes that can
# break ROM features are gated behind the opt-in hide_rom_markers flag.
LV=$(getprop ro.product.vendor.name 2>/dev/null)
case "$LV" in
    lineage_*) resetprop -n ro.product.vendor.name "${LV#lineage_}" ;;
esac
for LP in vendor.camera.aux.packagelist persist.vendor.camera.privapp.list; do
    LCV=$(getprop "$LP" 2>/dev/null)
    case "$LCV" in
        *org.lineageos.aperture*)
            # Drop whole entries (including variants such as .dev). Matching only
            # the bare name glued the ".dev" suffix onto the preceding package.
            LCV=$(echo "$LCV" | sed -e 's/^/,/' \
                                    -e 's/,org\.lineageos\.aperture[^,]*//g' \
                                    -e 's/^,//')
            resetprop -n "$LP" "$LCV"
            ;;
    esac
done
# Lineage Health HAL: LineageOS Settings shows the "Fast charging" / charging
# control toggles only when init.svc.vendor.lineage_health reports "running";
# deleting the prop makes Settings believe the HAL is down and HIDES the whole
# toggle (reported on LineageOS — the fast-charging switch disappears). The
# "lineage" in the prop name is a PI tell, but PI doesn't read init.svc.*, so
# dropping it costs the user a real feature for no integrity gain. Preserve by
# default; only delete when the user opts into aggressive marker hiding. See
# issue #7.
#   Opt-in:  hide_rom_markers=1 in alwaysstrong/config
as_on hide_rom_markers && \
    resetprop --delete init.svc.vendor.lineage_health 2>/dev/null

# ProjectInfinity-X (Android 16/17) moved its PI spoof to Settings.Secure, which
# resetprop at post-fs-data cannot reach. Clear it now that the Settings provider
# is up. The script self-gates on rom_spoof_block + ROM detection and backs up any
# value it clears (uninstall.sh restores it).
[ -x "$MODPATH/rom_spoof_block.sh" ] && sh "$MODPATH/rom_spoof_block.sh" settings 2>/dev/null

# --- DenyList: add the Google Play stack (entries only; never enforcement) ---
# Runs after boot_completed so the packages are registered. denylist.sh is a
# no-op unless denylist_gms is on, the manager is Magisk, and enforcement is off.
[ -f "$MODDIR/denylist.sh" ] && sh "$MODDIR/denylist.sh" 2>/dev/null
# Magisk forgets the switch when the app is reinstalled or root is granted again.
as_webui_notice 2>/dev/null
}&

_src=$(sed -n 's/^author=//p' "$MODDIR/module.prop" 2>/dev/null)
case "$_src" in *[Ee]vokerr*) ;; *)
  sed -i 's/^description=.*/description=⚠️ UNOFFICIAL BUILD — get the real one: gitlab.com\/Evokerr\/AlwaysStrong/' "$MODDIR/module.prop" 2>/dev/null
  log -t "AlwaysStrong" "unofficial build detected"
;; esac

# --- Conflict re-scan on every boot ---
# A user can install a conflicting module AFTER they've installed AlwaysStrong
# (the install-time scan in customize.sh only fires once). Re-run the same
# disable-known-conflicts pass at every boot so a fresh install of e.g.
# playintegrityfix doesn't silently break our hooks.
if [ -x "$MODDIR/conflict_scan.sh" ]; then
    MODPATH="$MODDIR" sh "$MODDIR/conflict_scan.sh" >/dev/null 2>&1
    n=$?
    [ "$n" -gt 0 ] && log -t "AlwaysStrong" "disabled $n conflicting module(s) at boot"
fi

# --- Wait for boot, then start TEE simulator ---
while [ "$(getprop sys.boot_completed)" != "1" ]; do sleep 2; done

# Kill stale TEE / aswatcher processes from a previous service run. Two engines
# do NOT belong in this sweep because their live daemon was already started early
# (above) and killing it would drop a keystore2 injection that a post-boot restart
# can't cleanly recover:
#   - TrickyStoreOSS: its process names aren't listed here, so it's already safe.
#   - TEESimulator (JingMatrix, teesim): its daemon carries the name "TEESimulator"
#     (the same name the RS daemon uses), so the name-based kill would catch the
#     LIVE teesim daemon. Skip the "TEESimulator" name entirely when teesim is the
#     active engine; for the RS engine (started late, below) it's still stale-cleanup.
for proc in supervisor daemon aswatcher; do
  for pid in $(pidof "$proc" 2>/dev/null); do
    kill -9 "$pid" 2>/dev/null
  done
done
if [ "${ATTEST:-}" != teesim ]; then
  for pid in $(pidof TEESimulator 2>/dev/null); do kill -9 "$pid" 2>/dev/null; done
  pkill -SIGKILL -f TEESimulator 2>/dev/null || true
fi

# (Re)start the active engine's daemon whenever it isn't alive — keyed on liveness,
# not on attest_early. A late engine (TEESimulator-RS) starts here for the first
# time; an early engine (teesim / TSOSS) that the sweep or a crash took down is
# revived immediately instead of waiting on the ~2 min watchdog.
if ! attest_alive 2>/dev/null; then
    attest_start
fi

# --- aswatcher native daemon (inotify target.txt + Xposed + conflict) ---
case "$(uname -m)" in
    aarch64)       AS_ABI=arm64-v8a ;;
    armv7*|armv8l) AS_ABI=armeabi-v7a ;;
    x86_64)        AS_ABI=x86_64 ;;
    i?86)          AS_ABI=x86 ;;
    *)             AS_ABI="" ;;
esac
AS_BIN="$MODDIR/bin/$AS_ABI/aswatcher"
if [ -x "$AS_BIN" ]; then
    {
        sleep 5
        "$AS_BIN" &
        log -t "AlwaysStrong" "aswatcher launched ($AS_ABI)"
    } &
fi

# --- manual pif.prop watcher (inotify) -----------------------------------
# A fingerprint dropped at /data/adb/tricky_store/pif.prop by hand is adopted
# like Advanced > Import (custom_pif on, auto_fp off), so the refresh never
# fetches over it. No-op when busybox has no inotifyd applet.
if [ -f "$MODDIR/pif_watch.sh" ]; then
    { sleep 6; MODPATH="$MODDIR" sh "$MODDIR/pif_watch.sh" start; } &
fi

# --- Anti-detection hardening (each opt-out via a no_* flag) --------------
# Runs after the TEE/aswatcher daemons are up. All three degrade quietly if
# their prerequisites are missing (no pif yet, SELinux blocks /proc writes).
{
    sleep 8   # let supervisor/daemon/aswatcher come up first

    # NOTE: prop_unify.sh (global resetprop of ro.product.*) ships but is
    # deliberately never invoked, on either engine. Both spoof Build/ro.product.*
    # where Play Integrity looks, so a global resetprop buys no integrity — and it
    # leaks the spoofed model to every process, so the device shows up as e.g.
    # "Pixel 10" in scrcpy/ADB. It stays in the tree for manual use only.

    # The Manufacturer Matcher module, when installed: follow the current keybox.
    [ -f "$MODDIR/matcher_sync.sh" ] && MODPATH="$MODDIR" sh "$MODDIR/matcher_sync.sh" >/dev/null 2>&1

    # Suppress our log tags + scrub ANR/tombstone traces (self-daemonizes).
    if as_on logcat_cleanup && [ -f "$MODDIR/logcat_cleanup.sh" ]; then
        MODPATH="$MODDIR" sh "$MODDIR/logcat_cleanup.sh" >/dev/null 2>&1 &
    fi
} &

# --- VBMeta digest (deferred, bounded) ---
# After a bootloader unlock ro.boot.vbmeta.digest reads 0000…, which boot-hash
# detectors flag. Resolve a valid 64-hex digest with a priority chain:
#   1. a valid non-zero value the bootloader already reports -> keep it (real).
#   2. our cached value (state key 'boot_hash') -> stable across boots, and skips
#      re-reading the partition (that read can stall early boot on some Xiaomis).
#   3. sha256 of the vbmeta partition -> deterministic from THIS device, so it is
#      stable every boot; computed once, then cached.
{
sleep 60
_valid_hash() {   # 64 hex chars, not all zero
    case "$1" in ''|*[!0-9a-fA-F]*) return 1 ;; esac
    [ "${#1}" -eq 64 ] || return 1
    case "$1" in *[!0]*) return 0 ;; *) return 1 ;; esac
}
_cur=$(resetprop ro.boot.vbmeta.digest 2>/dev/null | tr 'A-F' 'a-f' | tr -d ' \t\r\n')
if ! _valid_hash "$_cur"; then
    _bh=""
    if command -v st_get >/dev/null 2>&1; then
        _cached=$(st_get boot_hash | tr 'A-F' 'a-f' | tr -d ' \t\r\n')
        _valid_hash "$_cached" && _bh="$_cached"
    fi
    if [ -z "$_bh" ]; then
        for p in /dev/block/by-name/vbmeta /dev/block/by-name/vbmeta_a /dev/block/bootdevice/by-name/vbmeta; do
            [ -e "$p" ] && VBMETA_BLK="$p" && break
        done
        if [ -n "$VBMETA_BLK" ]; then
            _calc=$(dd if="$VBMETA_BLK" bs=4096 count=16 2>/dev/null | sha256sum 2>/dev/null | cut -d' ' -f1 | tr -d ' \t\r\n')
            _valid_hash "$_calc" && _bh="$_calc"
        fi
    fi
    if _valid_hash "$_bh"; then
        command -v st_set >/dev/null 2>&1 && st_set boot_hash "$_bh"
        resetprop -n ro.boot.vbmeta.digest "$_bh"
        log -t "AlwaysStrong" "VBMeta digest set: $(printf '%s' "$_bh" | cut -c1-16)... (resolved)"
        # The digest is the TEESimulator verifiedBootHash override. The daemon
        # harvested before this resolved, so push a fresh config/override now
        # instead of waiting for the hourly tick (no-op on the other engines).
        [ "$ATTEST" = teesim ] && command -v teesim_gen_config >/dev/null 2>&1 && teesim_gen_config
        # Same for CustomMyKeymint and OhMyKeymint: [trust] vb_hash is pinned from
        # this digest, and left to resolve it as "auto" on an unlocked bootloader
        # either would snapshot the all-zero value and keep attesting an orange
        # root of trust. Only one of the two is ever installed, so only one of
        # these functions is ever defined.
        [ "$ATTEST" = cmk ] && command -v cmk_gen_config >/dev/null 2>&1 && cmk_gen_config
        [ "$ATTEST" = omk ] && command -v omk_gen_config >/dev/null 2>&1 && omk_gen_config
    fi
fi
}&

# --- Housekeeping in background ---
{
    # /sdcard is not there before the first unlock
    _i=0; while [ ! -d /sdcard/Android ] && [ "$_i" -lt 240 ]; do sleep 5; _i=$((_i + 1)); done
    # Recovery folders on /sdcard give the phone away. An empty one is removed, one
    # with something in it is moved, and the user is told where to: it may hold their
    # only backup. The Troubleshoot tab shows the place as well, and uninstall.sh puts it back.
    # Detectors look for the names too, so what the user is shown is only the folder
    # they are all kept in.
    _mf=/data/adb/.moved_folders; _moved=0
    for _to in /data/adb/.recovery_backup_*; do      # where earlier versions put them
        [ -d "$_to" ] && mkdir -p "$_mf" && [ ! -e "$_mf/${_to#*.recovery_backup_}" ] &&
            mv "$_to" "$_mf/${_to#*.recovery_backup_}" 2>/dev/null
    done
    for rdir in TWRP Fox OrangeFox PBRP PitchBlack Recovery; do
        target="/sdcard/$rdir"
        if [ -d "$target" ] && [ "$(ls -A "$target" 2>/dev/null)" ]; then
            # a name of its own each time: moved onto an older one it would end up inside
            # it, and the time after that not be moved at all
            mkdir -p "$_mf"; chmod 700 "$_mf"
            _to="$_mf/$rdir"; _i=1
            while [ -e "$_to" ]; do _i=$((_i + 1)); _to="$_mf/${rdir}_$_i"; done
            mv "$target" "$_to" 2>/dev/null
            [ -d "$_to" ] && _moved=1
        elif [ -d "$target" ]; then
            rmdir "$target" 2>/dev/null
        fi
    done
    rm -f /sdcard/.twrps 2>/dev/null
    if [ "$_moved" = 1 ]; then
        log -t "AlwaysStrong" "a folder was moved off /sdcard to $_mf"
        # as the shell user, a notification from root is never shown
        su 2000 -c "cmd notification post -S bigtext -t 'Your backup folder was moved' as_moved 'Apps can detect it on the internal storage, so AlwaysStrong moved it. Nothing was deleted. It is now in $_mf'" >/dev/null 2>&1
    fi
}&

# --- TEESimulator + aswatcher watchdog ---
{
    while true; do
        sleep 120
        if ! attest_alive; then
            log -t "AlwaysStrong" "attestation daemon died, restarting..."
            attest_start
        fi
        if [ -x "$AS_BIN" ] && ! pidof aswatcher >/dev/null 2>&1; then
            log -t "AlwaysStrong" "aswatcher died, restarting..."
            "$AS_BIN" &
        fi
        if [ -f "$MODDIR/pif_watch.sh" ]; then
            _pw=$(st_get pifwatch_pid 2>/dev/null)
            case "$_pw" in
                ''|*[!0-9]*) MODPATH="$MODDIR" sh "$MODDIR/pif_watch.sh" start ;;
                *) grep -q pif_watch "/proc/$_pw/cmdline" 2>/dev/null || MODPATH="$MODDIR" sh "$MODDIR/pif_watch.sh" start ;;
            esac
        fi
    done
}&

# --- First-boot auto-action (once per install) ---------------------------
# One automatic press of [Action] on the FIRST boot after install, so a fresh
# install lands STRONG without the user ever opening the WebUI. First boot only
# on purpose — a plain reboot does NOT re-run it; ongoing refresh is the hourly
# loop's job.
#
# It runs the real action.sh, the exact same path a manual press takes: build
# the target list, fetch the fingerprint with all three sources (native crawl,
# upstream fetcher, then the shipped local props as a guaranteed fallback),
# enforce the STRONG spoof flags, sync the security patch, and restart PI. The
# old inline copy here skipped the target-list build and the local fingerprint
# fallback, so on a first boot where the network crawl wasn't ready yet it left
# no usable fingerprint and the device sat at BASIC until a manual press —
# which is exactly the "first-boot Action doesn't happen" bug. Calling action.sh
# means there is only one copy of that logic and no weaker duplicate to drift.
#
# The .bootstrapped marker lives in MODDIR, which is wiped on uninstall/update,
# so a reinstall re-bootstraps but a reboot doesn't.
if [ ! -f "$MODDIR/.bootstrapped" ]; then
{
    # Right as the device comes up — no long pre-wait. Only a short settle so
    # GMS has started, then a brief network probe (cap ~12s) and go: action.sh
    # has a guaranteed local-fingerprint fallback, so it reaches STRONG even
    # before the network is ready, and the hourly loop later refreshes to a
    # freshly fetched fingerprint. (Lite's standalone-PIF timing is handled by
    # the separate every-boot re-sync below, so no extra wait is needed here.)
    sleep 5
    j=0
    until ping -c1 -W2 1.1.1.1 >/dev/null 2>&1; do
        j=$((j+1)); [ $j -gt 6 ] && break
        sleep 2
    done
    log -t "AlwaysStrong-boot" "first boot: auto-pressing Action"

    # Run action.sh under busybox ash: its `set +o standalone` line needs ash,
    # and toybox sh (some ROMs' default) aborts there. Fall back to plain sh
    # (this service already runs under the manager's ash) if no busybox is found.
    BB=""
    for bb in /data/adb/magisk/busybox /data/adb/ksu/bin/busybox /data/adb/ap/bin/busybox \
              /data/adb/modules/busybox-ndk/system/*/busybox; do
        [ -x "$bb" ] && BB="$bb" && break
    done
    if [ -n "$BB" ]; then
        AS_FAST=1 "$BB" sh "$MODDIR/action.sh" >"$AS_LOGS/action-boot.log" 2>&1
    else
        AS_FAST=1 sh "$MODDIR/action.sh" >"$AS_LOGS/action-boot.log" 2>&1
    fi

    touch "$MODDIR/.bootstrapped"
    log -t "AlwaysStrong-boot" "first boot: Action done"
}&
fi

# --- Lite + standalone PIF: re-sync shortly after every boot -------------
# Separate from the first-boot Action above and NOT one-shot: a standalone
# PlayIntegrityFork/Fix re-runs its own autopif on every boot and resets the
# spoof flags to weak defaults (Fork: spoofVendingFinger 1 -> 0), which would
# drop the Lite verdict after a plain reboot. Once its boot autopif has had time
# to land, mirror its fingerprint into the attested identity and re-assert the
# STRONG flags. No-op on the other lines and when no PIF is installed; the hourly
# loop keeps it in sync from there.
if grep -q '^ENGINE=none' "$MODDIR/engine.sh" 2>/dev/null; then
    { sleep 90; sh "$MODDIR/lite_pif_sync.sh" 2>&1 | log -t "AlwaysStrong-boot"; } &
fi

# The module list text in the user's language: an install or update puts the English
# one back. No network, and nothing is written when it is right already.
[ -x "$MODDIR/status_fetch.sh" ] && MODPATH="$MODDIR" sh "$MODDIR/status_fetch.sh" lang >/dev/null 2>&1

# --- Status: one fetch shortly after every boot ---------------------------
# The refresh loop below only fetches the status AFTER its first full wait, so
# the prefix in module.prop stayed whatever it was before the reboot (or absent
# after an update) for a whole interval, even when the server had since moved
# from STRONG to DEVICE. Skipped on the first boot after install: the auto
# Action above fetches it itself.
if [ -f "$MODDIR/.bootstrapped" ] && [ -x "$MODDIR/status_fetch.sh" ]; then
{
    sleep 20
    j=0
    until ping -c1 -W2 1.1.1.1 >/dev/null 2>&1; do
        j=$((j+1)); [ $j -gt 15 ] && break
        sleep 4
    done
    MODPATH="$MODDIR" sh "$MODDIR/status_fetch.sh" boot 2>&1 | log -t "AlwaysStrong-boot"
}&
fi

# fp_spoof_drift: 0 when at least one STRONG spoof flag is MISSING or wrong in
# a prop file the engine reads, 1 when every target already carries every flag
# verbatim.
#
# This exists so the hourly pass can keep its safety net without paying for it.
# engine_enforce_spoof used to run on every pass because upstream's own fetcher
# leaves a WEAK config behind (Fork's migrate.sh / autopif4.sh write
# spoofProvider=1 and spoofVendingFinger=0), which silently drops the verdict an
# hour after boot. That reason is real, but the enforce is a WRITE: sed -i (or
# asfetch enforce-spoof) rewrites all four target files, one of which is
# $CONFIG_DIR/pif.prop, the file pif_watch.sh holds an inotify watch on. So the
# check is split from the fix: verifying costs a handful of greps and no write,
# and only genuine drift (a ROM, another module, a hand edit, an upstream script)
# triggers the rewrite. A CRLF-saved file reads as drifted on its first pass and
# is normalised by the enforce, after which it is clean, so it cannot loop.
#
# A caller must still enforce unconditionally after anything that is KNOWN to
# write a fresh prop file; this only answers "has something else moved it".
AS_CR=$(printf '\r')
fp_spoof_drift() {
    command -v engine_spoof_kv >/dev/null 2>&1 || return 1
    _kvs=$(engine_spoof_kv)
    # Lite (ENGINE=none) has no flags of its own to enforce: never "drifted".
    [ -n "$_kvs" ] || return 1
    for _f in $(engine_pif_targets); do
        [ -f "$_f" ] || continue
        # Each file is read ONCE, in the shell. No grep: that keeps the check
        # free of any dependence on whether this device's grep is toybox or
        # busybox (and on -x/-F existing in it), spawns no process per key, and
        # compares literally, so a spoof.conf value carrying a regex
        # metacharacter cannot fool it. These prop files are a few dozen lines.
        _have=" "
        while IFS= read -r _ln || [ -n "$_ln" ]; do
            case "$_ln" in *"$AS_CR") _ln=${_ln%"$AS_CR"} ;; esac
            _have="$_have$_ln "
        done < "$_f"
        for _kv in $_kvs; do
            # A flag the file does not carry AT ALL counts as drift too: that is
            # exactly what upstream's migrate.sh leaves behind (it drops the keys
            # it does not know) and what engine_enforce_spoof appends back.
            case "$_have" in *" $_kv "*) ;; *) return 0 ;; esac
        done
    done
    return 1
}

# fp_live: the file this engine's zygisk reads holds a usable fingerprint.
fp_live() {
    case "$ENGINE" in
        fork) _f="$MODDIR/custom.pif.prop" ;;
        *)    _f="$MODDIR/pif.prop" ;;
    esac
    grep -q '^FINGERPRINT=google/' "$_f" 2>/dev/null
}

# --- Hourly refresh (fingerprint + keybox, each toggle-able from WebUI) --
# The WebUI writes the switches into alwaysstrong/config:
#   auto_fp=0      -> skip the fingerprint refresh
#   custom_pif=1   -> user imported a pif; never fetch over it
#   auto_keybox=0  -> skip the keybox fetch
# Keybox-only restarts PI when it actually changed (exit 0); fingerprint
# updates are picked up naturally on the next PI invocation, so we don't
# kick running banking apps for cosmetic refreshes.
{
    export MODPATH="$MODDIR"
    # Interval is user-configurable from the WebUI. Default 1h, floor 60s so a
    # misconfigured 0/-1/garbage can't busy-spin the loop (as_int clamps).
    #
    # The wait is counted in slices rather than slept in one go: `sleep "$(as_int
    # interval_sec)"` read the setting once, at the START of the wait, so turning
    # 60 minutes into 1 still sat out the rest of the hour and the new interval
    # looked like it had been ignored. A slice is at most 60s — the shortest
    # interval that can be set — so a change is picked up within a minute, and
    # the time already waited counts towards the new interval, which makes a
    # shortened one fire at once.
    #
    # The interval is read once, when the wait starts - and the wait is dropped
    # the moment it changes, because whoever writes the setting tells us
    # (as_store.sh's as_notify -> CONT). It is the way nginx handles a changed
    # config: the daemon does not watch the file, `nginx -s reload` tells it.
    # Nothing is polled here, so an idle hour costs exactly one wakeup, as it
    # did before any of this.
    #
    # The sleep runs in the background and is waited on: a shell only runs a
    # trap once the foreground child is done, so a plain `sleep 3600` would
    # swallow the signal for the rest of the hour - the very thing being fixed.
    #
    # A config edited by hand sends no signal; `sh as_store.sh reload` does, and
    # without it the change lands on the next cycle.
    RESET=0
    # In a background block $$ is the PARENT shell's pid and `sh -c 'echo $PPID'`
    # answers for whichever shell the command substitution forked - both name the
    # wrong process, and the signal then goes to a shell with no trap for it. The
    # first field of /proc/self/stat is read by a builtin in THIS process.
    read LOOP_PID _ < /proc/self/stat 2>/dev/null || LOOP_PID=$$
    # the pid plus its start time (a pid on its own is not an identity, the
    # system reuses them), kept as one line in the state file rather than a file
    # of its own
    st_set refresh "$LOOP_PID $(_proc_start "$LOOP_PID")"
    # CONT rather than USR1: should the stored pid ever name something else, the
    # default action for CONT is to carry on, while USR1 terminates.
    #
    # RESET is set only when there IS a wait to interrupt. A signal that arrives
    # while the refresh itself is running has nothing to cancel - the next wait
    # reads the new interval by itself - and leaving the flag set would have made
    # that wait end in a `continue`, silently skipping one whole cycle.
    trap '[ -n "$SLEEP_PID" ] && { RESET=1; kill "$SLEEP_PID" 2>/dev/null; }' CONT
    while true; do
        sleep "$(as_int interval_sec 60)" &
        SLEEP_PID=$!
        wait "$SLEEP_PID" 2>/dev/null
        SLEEP_PID=""
        if [ "$RESET" = 1 ]; then
            RESET=0          # interval changed: drop this wait, start the new one now
            continue
        fi
        # The self-write window (pif_watch.sh must not take our own write for a
        # hand-placed pif.prop) is raised right before a write, never on a pass
        # that changes nothing.
        if ! as_on custom_pif && as_on auto_fp && [ "${ENGINE:-none}" != "none" ]; then
            # pif_native_fetch.sh reports three outcomes:
            #   0  a new fingerprint was fetched and installed
            #   2  the server is serving the identity that is already live, so
            #      it wrote nothing at all
            #   *  the fetch/parse/install failed
            # Only a real FAILURE may fall through to upstream's own fetcher.
            # Reading "unchanged" as a failure would hand engine_autopif a
            # perfectly current fingerprint and let it install a DIFFERENT
            # (newest-Pixel, non-STRONG) one every hour, which is the churn this
            # whole path exists to stop.
            FP_DONE=0        # the fetcher answered (installed or already current)
            FP_WROTE=0       # a prop file was (re)written this pass
            if [ -x "$MODDIR/pif_native_fetch.sh" ]; then
                _fpout=$(sh "$MODDIR/pif_native_fetch.sh" 2>&1)
                _fprc=$?
                case "$_fprc" in
                    0) FP_DONE=1; FP_WROTE=1 ;;
                    2) FP_DONE=1 ;;
                esac
                [ "$_fprc" = 2 ] || echo "$_fpout" >"$AS_LOGS/autopif.log"
                echo "$_fpout" | log -t "AlwaysStrong-hourly"
            fi
            if [ "$FP_DONE" = 0 ] && ! as_on custom_pif; then
                # No network, or the server is down: the newest one the phone has,
                # which can be the one shipped in the zip. Writes nothing when that
                # is already loaded.
                _fpout=$(fp_offline 2>&1); _fprc=$?
                [ -n "$_fpout" ] && echo "$_fpout" | log -t "AlwaysStrong-hourly"
                [ "$_fprc" = 0 ] && { FP_DONE=1; FP_WROTE=1; }
            fi
            if [ "$FP_DONE" = 0 ] && fp_live; then
                # Already the newest: it stays. The next pass asks again.
                log -t "AlwaysStrong-hourly" "fingerprint server not reached, keeping the current one"
                FP_DONE=1
            fi
            # Looked at again: one may have been imported while the download was failing.
            if [ "$FP_DONE" = 0 ] && ! as_on custom_pif; then
                st_set pif_selfwrite "$(date +%s)"
                # Counts as a write whatever it returns: autopif4.sh can leave a
                # freshly migrated (and WEAK-flagged) custom.pif.prop behind and
                # still exit non-zero, so its output always needs the follow-up
                # patch sync + spoof enforce below.
                FP_WROTE=1
                engine_autopif 2>&1 | log -t "AlwaysStrong-hourly"
            fi
            if [ "$FP_WROTE" = 1 ]; then
                st_set pif_selfwrite "$(date +%s)"
                # The identity moved (or upstream's fetcher just rewrote it):
                # re-derive the attested security patch from the new pif, and
                # re-assert the STRONG flags, because upstream's fetcher resets
                # them to a WEAK config (Fork's migrate.sh writes spoofProvider=1
                # / spoofVendingFinger=0), which would silently drop the verdict
                # an hour after boot.
                [ -f "$MODDIR/sync_patch.sh" ] && sh "$MODDIR/sync_patch.sh" 2>&1 | log -t "AlwaysStrong-hourly"
                engine_enforce_spoof
            elif fp_spoof_drift; then
                # Nothing was written, so nothing needs re-deriving: sync_patch
                # is skipped outright. Its inputs are the active fingerprint
                # (unchanged) and the WebUI's per-partition patch overrides,
                # which already apply themselves the moment they are edited, and
                # post-fs-data.sh runs it on every boot, so an hourly re-run on
                # an unchanged pif only rewrote security_patch.txt,
                # /data/adb/pif.prop and the *.security_patch line to the same
                # values. The spoof flags are still CHECKED every pass (that is
                # the one failure this loop is here to catch) and only a real
                # deviation costs a write.
                log -t "AlwaysStrong-hourly" "spoof flags drifted, re-enforcing"
                st_set pif_selfwrite "$(date +%s)"
                engine_enforce_spoof
                # /data/adb/pif.prop is a copy of it
                [ -f "$MODDIR/sync_patch.sh" ] && sh "$MODDIR/sync_patch.sh" 2>&1 | log -t "AlwaysStrong-hourly"
            fi
        elif [ "${ENGINE:-none}" = "none" ] && as_on auto_fp; then
            st_set pif_selfwrite "$(date +%s)"
            # Lite line: no bundled engine to autopif, but if the user runs their
            # own standalone PlayIntegrityFork, mirror its fingerprint into the
            # attested identity and re-assert the STRONG spoof flags it keeps
            # resetting (spoofVendingFinger 1 -> 0). No-op with no PIF present.
            sh "$MODDIR/lite_pif_sync.sh" 2>&1 | log -t "AlwaysStrong-hourly"
        fi
        # Fingerprint refresh done: drop the self-write window.
        if [ -n "$(st_get pif_selfwrite)" ]; then
            [ -s "$CONFIG_DIR/pif.prop" ] &&
                st_set pif_last_auto_sha "$(sha256sum "$CONFIG_DIR/pif.prop" 2>/dev/null | cut -c1-64)"
            st_del pif_selfwrite
        fi
        if ! as_on custom_keybox && as_on auto_keybox && [ -x "$MODDIR/keybox_fetch.sh" ]; then
            kbout=$(sh "$MODDIR/keybox_fetch.sh" 2>&1)
            kbrc=$?
            [ -n "$kbout" ] && echo "$kbout" | log -t "AlwaysStrong-hourly"
            if [ "$kbrc" = "0" ]; then
                log -t "AlwaysStrong-hourly" "keybox updated, restarting PI"
                as_killpi
            fi
        fi
        # Status — independent of toggles; cheap GET, idempotent module.prop write
        if [ -x "$MODDIR/status_fetch.sh" ]; then
            sh "$MODDIR/status_fetch.sh" 2>&1 | log -t "AlwaysStrong-hourly"
        fi
        # TEESimulator (JingMatrix) only: keep its config.json target list in sync
        # with target.txt so a newly installed app is attested without a reboot.
        # No-op / undefined on the other engines.
        command -v teesim_gen_config >/dev/null 2>&1 && teesim_gen_config
        # CustomMyKeymint / OhMyKeymint: same job, and it is also what re-pushes
        # the attested identity + patch after the fingerprint refresh above
        # installed a new one. Without this the attestation keeps the previous
        # Pixel and Build(new) != attest(old) drops the verdict below STRONG.
        command -v cmk_gen_config    >/dev/null 2>&1 && cmk_gen_config
        command -v omk_gen_config    >/dev/null 2>&1 && omk_gen_config
    done
}&
