#!/system/bin/sh
# AlwaysStrong's own storage — one directory instead of two dozen loose files.
#
# Everything the module keeps between boots used to be its own file in
# /data/adb/tricky_store: a marker file per toggle (no_auto_fp, no_auto_keybox,
# hide_rom_markers, ...), the interval, the per-app map, the logs, the engine
# loop pids and every download-in-flight, all mixed in with the keystore
# engine's own keybox.xml / target.txt / hbk / persistent_keys. The engine's
# files stay where the engine reads them; ours now live under one roof:
#
#   /data/adb/tricky_store/alwaysstrong/
#     config      user settings, key=value      (auto_fp=0, interval_sec=1800)
#     state       internal state, key=value     (kb_engine=asfetch, fp_idx=2,
#                 and the pids of the loops we run: refresh=, ts_loop=, ...)
#     apps.map    per-app keybox + mode          (was app_keybox.map)
#     packages    user-added target packages     (was custom_packages)
#     spoof.conf  spoof-flag overrides from the Advanced tab
#     imported    keyboxes imported from the WebUI, one file name per line
#     logs/       autopif.log, action-boot.log, action-reset.log
#     tmp/        downloads in flight, emptied on boot (usually empty)
#
# Anything new belongs in one of these as a LINE, not as another file: the
# directory next door is the engine's and this one should stay readable.
#
# Use it either way:
#   . "$MODPATH/as_store.sh"        # helpers: as_on, as_get, as_set, st_get, ...
#   sh as_store.sh get auto_fp      # or as a command, which is what the WebUI calls
#
# Settings are named for what they DO (auto_fp=1 means the fingerprint refreshes
# itself), never for what they switch off — the old "no_auto_fp exists" spelling
# made every read a double negative. Legacy layouts are imported on the first
# run by as_migrate, so an update keeps every setting the user had.

AS_CFG_ROOT=${AS_CFG_ROOT:-/data/adb/tricky_store}
AS_DIR="$AS_CFG_ROOT/alwaysstrong"
AS_CONF="$AS_DIR/config"
AS_STATE="$AS_DIR/state"
AS_APPS="$AS_DIR/apps.map"
AS_PKGS="$AS_DIR/packages"
AS_SPOOF="$AS_DIR/spoof.conf"
AS_IMPORTED="$AS_DIR/imported"
AS_FP_SAVED="$AS_DIR/last_fingerprint.prop"   # what the server last served, for offline use
AS_KB_SAVED="$AS_DIR/last_keybox.xml"            # the automatic keybox, to go back to from a custom one
AS_KB_CUSTOM="$AS_DIR/custom_keybox.xml"         # the user's own, put aside while the custom keybox is off
AS_KB_LOCK="$AS_DIR/keybox"                      # _kv_lock name for whoever replaces keybox.xml
AS_LOGS="$AS_DIR/logs"
AS_TMP="$AS_DIR/tmp"

# Every helper below swallows the status of commands whose failure is normal
# (a key that is not there, a grep that matches nothing). A caller running under
# `set -e` — the installer, a test harness — would otherwise die on a setting
# simply being unset.
as_init() {
    mkdir -p "$AS_LOGS" "$AS_TMP" 2>/dev/null || :
    # module scripts run with umask 000, so say what these should be instead of
    # leaving the tree world-writable
    chmod 700 "$AS_DIR" "$AS_LOGS" "$AS_TMP" 2>/dev/null || :
    return 0
}

# Recycle the Play Integrity stack so a freshly applied fingerprint / keybox
# takes effect at once — the user shouldn't have to force-close Play Store by
# hand for the new identity to show up.
#
# NOT `killall com.google.android.gms.unstable` / `killall com.android.vending`:
#   * The DroidGuard sandbox (com.google.android.gms.unstable) runs in an
#     isolated SELinux domain that denies SIGKILL from the shell/root domain
#     (killall returns "Operation not permitted"), so the integrity sandbox was
#     never actually recycled — the new fingerprint only took on the next cold
#     boot or when the user killed it from Settings.
#   * killall matches a process's full argv[0], so `com.android.vending` kills
#     the main process but leaves the :background / :quick_launch children (a
#     different argv[0]) alive, holding the stale identity.
# Play Store (com.android.vending) takes a full `am force-stop`: it has no
# dependency link back to the root manager app, so the stop stays contained, and
# it clears the verdict cache plus the :background / :quick_launch children in
# one shot.
#
# GMS must NOT be force-stopped. forceStopPackage also tears down every package
# bound to GMS, and on a root manager that includes the Magisk / KernelSU /
# APatch app running this very Action. The ROM logs it plainly:
#   am_kill: com.topjohnwu.magisk ... stop com.google.android.gms due to from pid N
# so the user is thrown out of the app the instant Action finishes (STRONG still
# lands, since the spoof is already applied by then). Use `am kill`: it still
# routes through system_server, so it signals the isolated DroidGuard sandbox
# that killall could not (no EPERM), but it recycles only GMS's own background
# processes without the force-stop dependency cascade. GMS restarts on demand
# with the new props injected at fork.
#
# `am` is not always usable though. On some Android 17 builds (seen on a Pixel
# 10 Pro Fold, CP2A.260605.012, Magisk 31.1) the binder call behind it fails:
#   cmd: Failure calling service activity: Failed transaction (2147483646)
# so neither call does anything, Play Store / DroidGuard keep the old keybox and
# fingerprint, and STRONG never lands. On those same devices `killall -9` works
# (the sandbox is not shielded there), so it always runs after `am` as a second
# path: where `am` already recycled everything there is nothing left to match,
# and where the sandbox denies SIGKILL it just fails quietly. Both stdout and
# stderr go to /dev/null so the cmd failure line no longer leaks into the log.
as_killpi() {
    am force-stop com.android.vending >/dev/null 2>&1
    am kill com.google.android.gms >/dev/null 2>&1
    killall -9 com.google.android.gms.unstable com.android.vending com.android.vending:background com.android.vending:quick_launch >/dev/null 2>&1
    return 0
}

# Which Zygisk is there to load the bundled PIF library? Prints its name; fails
# when there is none, and then no fingerprint is ever applied. A provider module
# first, then what Magisk and a few KernelSU forks have built in.
as_zygisk() {
    for _z in zygisksu rezygisk neozygisk brezygisk BreZygisk nyazygisk yukizygisk nextzygisk NextZygisk; do
        _z=/data/adb/modules/$_z
        [ -f "$_z/module.prop" ] && [ ! -e "$_z/disable" ] && [ ! -e "$_z/remove" ] || continue
        sed -n 's/^name=//p' "$_z/module.prop" | head -1
        return 0
    done
    for _z in magisk /debug_ramdisk/magisk /sbin/magisk /data/adb/magisk/magisk; do
        command -v "$_z" >/dev/null 2>&1 || continue
        case "$("$_z" --sqlite "SELECT value FROM settings WHERE key='zygisk'" 2>/dev/null)" in
            *value=1*) echo "Magisk Zygisk"; return 0 ;;
        esac
        break
    done
    if [ -x /data/adb/ksud ]; then
        for _z in kazezygisk zygisk; do
            if /data/adb/ksud "$_z" status 2>/dev/null | grep -qiE '(enabled|active|injected)"?[[:space:]]*:[[:space:]]*(true|yes|on|1)'; then
                echo "built-in Zygisk"; return 0
            fi
        done
    fi
    case "$(getprop ro.dalvik.vm.native.bridge 2>/dev/null)" in
        *zygisk*) echo "Zygisk"; return 0 ;;
    esac
    return 1
}

# Magisk itself, not KernelSU or APatch.
as_magisk() {
    [ "$KSU" != true ] && [ "$APATCH" != true ] || return 1
    command -v magisk >/dev/null 2>&1 || [ -x /debug_ramdisk/magisk ] || [ -x /sbin/magisk ]
}

# as_webui_notice [0|1]: the "KsuWebUI was granted Superuser rights" message Magisk
# shows every time the page is opened. It is a switch Magisk keeps per app (the
# Notifications one on its Superuser page), and this flips that one for the KsuWebUI
# app only; the root permission itself is not touched. No argument = what the
# hide_webui_notice setting asks for, and nothing at all while that is off.
as_webui_notice() {
    _wn=$1
    if [ -z "$_wn" ]; then as_on hide_webui_notice || return 0; _wn=0; fi
    case "$_wn" in 0|1) ;; *) return 1 ;; esac
    command -v magisk >/dev/null 2>&1 || return 1
    # /data/data is still encrypted at early boot (uninstall.sh) and before the first unlock
    _wu=$(stat -c %u /data/user_de/0/io.github.a13e300.ksuwebui 2>/dev/null ||
          stat -c %u /data/data/io.github.a13e300.ksuwebui 2>/dev/null)
    case "$_wu" in ''|*[!0-9]*) return 1 ;; esac
    case "$(magisk --sqlite "SELECT notification FROM policies WHERE uid=$_wu" 2>/dev/null)" in
        *notification=$_wn*) return 0 ;;
        *notification=*) magisk --sqlite "UPDATE policies SET notification=$_wn WHERE uid=$_wu" >/dev/null 2>&1 ;;
        *) return 1 ;;       # not granted yet
    esac
}

# Every setting there is, in the order the config file lists them.
AS_KEYS="auto_fp auto_keybox prefer_green status_indicator status_notify rom_spoof_block clean_rom_traces spoof_patch_props
         force_patch_props logcat_cleanup prop_unify denylist_gms auto_target exclude_nonpi hide_rom_markers
         hide_webui_notice custom_keybox custom_pif patch_system patch_vendor patch_boot interval_sec"

# What a setting means when nothing has been written. Everything the module does
# on its own is on; the opt-ins are off. spoof_patch_props is opt-in: by default
# the device keeps its real Settings / getprop patch date (Play Integrity reads
# the patch through the PIF hook + the TEE attestation, both of which still
# follow the fingerprint), and only a user who wants Build.VERSION.SECURITY_PATCH
# rewritten to the attested date turns it on.
as_default() {
    case "$1" in
        auto_fp|auto_keybox|prefer_green|status_indicator|rom_spoof_block|clean_rom_traces|logcat_cleanup|prop_unify|denylist_gms|auto_target) echo 1 ;;
        custom_keybox|custom_pif|spoof_patch_props|force_patch_props|hide_rom_markers|status_notify|exclude_nonpi) echo 0 ;;
        hide_webui_notice) if as_magisk; then echo 1; else echo 0; fi ;;   # only Magisk shows it
        interval_sec) echo 3600 ;;
        *) echo "" ;;
    esac
}

# --- key=value files ------------------------------------------------------
# Values are single-line and never quoted; a key that is not in the file is
# simply unset, so a setting at its default costs no bytes at all.
# --- write lock --------------------------------------------------------
# Every writer below rewrites the WHOLE file: it greps the key out of a snapshot
# and appends the new line. Two processes writing DIFFERENT keys at the same time
# therefore lose one of them, because the loser's snapshot was taken before the
# winner's line landed, and both used the same "$file.new" temp name so they
# could even trample each other mid-write.
#
# This is not theoretical. It was reproduced on device: pif_watch.sh's inotify
# handler wrote pif_last_auto_sha from a snapshot that still carried
# pif_selfwrite, and that write landed just after reapply_spoof.sh had deleted
# pif_selfwrite. The deleted key came back, the stale self-write window then made
# the watcher ignore a genuine hand-placed fingerprint, and the module looked
# like it was simply ignoring the user. The same race silently drops WebUI
# toggles whenever two writes overlap.
#
# mkdir is atomic on every filesystem Android puts /data/adb on, so it is the
# lock. A holder killed mid-write leaves the directory behind, so the wait is
# bounded and a lock that outlives the bound is taken over rather than deadlocked
# on: losing one write is bad, hanging the Action or the boot is worse.
_KV_LOCK_TRIES=25
_kv_lock() {
    _kll="$1.lock"
    _kln=0
    while ! mkdir "$_kll" 2>/dev/null; do
        _kln=$((_kln + 1))
        if [ "$_kln" -ge "$_KV_LOCK_TRIES" ]; then
            # Presumed dead holder: drop its lock and take ours. If even that
            # fails, carry on unlocked rather than lose the write entirely.
            rm -rf "$_kll" 2>/dev/null
            mkdir "$_kll" 2>/dev/null
            break
        fi
        # "command": action.sh turns sleep into a no-op on the first boot, and the
        # wait would be over, and a live lock taken, before its holder is done.
        command sleep 0.1 2>/dev/null || command sleep 1
    done
    unset _kln
    return 0
}
_kv_unlock() { rm -rf "$1.lock" 2>/dev/null; unset _kll; return 0; }

_kv_get() {
    # _kv_get <file> <key> — empty when unset, and always a success status: a
    # caller running under `set -e` must not die just because a setting has
    # never been written.
    [ -f "$1" ] || return 0
    sed -n "s/^$2=//p" "$1" 2>/dev/null | head -1
    return 0
}

_kv_set() {
    # _kv_set <file> <key> <value> — rewritten through a temp file, so a kill
    # mid-write can never leave a half-line the next boot reads as garbage.
    as_init
    _kvf="$1"; _kvk="$2"; _kvv="$3"
    [ -f "$_kvf" ] || : > "$_kvf"
    # Already that value: leave the file alone, the hourly pass sets several.
    if grep -q "^$_kvk=" "$_kvf" 2>/dev/null && [ "$(_kv_get "$_kvf" "$_kvk")" = "$_kvv" ]; then
        unset _kvf _kvk _kvv
        return 0
    fi
    _kv_lock "$_kvf"
    { grep -v -e "^$_kvk=" -e "^$" "$_kvf" 2>/dev/null; echo "$_kvk=$_kvv"; } > "$_kvf.new.$$" 2>/dev/null &&
        mv -f "$_kvf.new.$$" "$_kvf" 2>/dev/null
    rm -f "$_kvf.new.$$" 2>/dev/null
    chmod 600 "$_kvf" 2>/dev/null || :
    _kv_unlock "$_kvf"
    unset _kvf _kvk _kvv
    return 0
}

_kv_del() {
    # _kv_del <file> <key> — dropping the only line in the file leaves grep with
    # nothing to print, which is exit 1 and not an error here, so the status is
    # swallowed rather than handed to a caller running under `set -e`.
    [ -f "$1" ] || return 0
    grep -q "^$2=" "$1" 2>/dev/null || return 0     # not there: nothing to rewrite
    _kv_lock "$1"
    grep -v -e "^$2=" -e "^$" "$1" 2>/dev/null > "$1.new.$$" || :
    mv -f "$1.new.$$" "$1" 2>/dev/null || :
    rm -f "$1.new.$$" 2>/dev/null
    _kv_unlock "$1"
    return 0
}

# --- settings -------------------------------------------------------------
as_get() {
    # as_get <key> [fallback] — the stored value, else the default
    _v=$(_kv_get "$AS_CONF" "$1")
    [ -n "$_v" ] || _v=${2:-$(as_default "$1")}
    echo "$_v"
    unset _v
    return 0
}

# _proc_start <pid> — the process's start time from /proc/<pid>/stat. The comm
# field is wrapped in parentheses and can itself contain spaces, so everything
# up to the last ')' is dropped before counting fields; start time is then the
# 20th.
_proc_start() {
    _ps=$(cat "/proc/$1/stat" 2>/dev/null) || return 0
    _ps=${_ps##*) }
    # shellcheck disable=SC2086
    set -- $_ps
    echo "${20}"
    unset _ps
    return 0
}

# as_notify — tell a running refresh loop that the interval changed, so the new
# one starts counting from now instead of after the old one runs out. Called on
# every interval write, and by hand through `sh as_store.sh reload` after the
# file has been edited outside the module - nothing polls this file.
#
# The loop leaves "<pid> <start time>" in state as `refresh=` and traps CONT. A
# stale file from an earlier boot can name a pid the system has since handed to
# someone else, so the start time has to match too - a pid alone is not an
# identity. CONT is also the one signal whose default action harms nothing, in
# case something slips through anyway (USR1 would terminate it).
as_notify() {
    _line=$(st_get refresh)
    _p=${_line%% *}
    _t=${_line#* }
    [ "$_t" = "$_p" ] && _t=""
    case "$_p" in ''|*[!0-9]*) unset _line _p _t; return 0 ;; esac
    if [ -n "$_t" ] && [ "$_t" != "$(_proc_start "$_p")" ]; then
        unset _line _p _t; return 0
    fi
    kill -CONT "$_p" 2>/dev/null || :
    unset _line _p _t
    return 0
}

# A write goes through as_seed afterwards, so the file keeps one line per
# setting in the order as_default lists them instead of drifting as changed
# keys pile up at the end - this file is meant to be read by a person.
as_set() {
    _kv_set "$AS_CONF" "$1" "$2"
    as_seed
    [ "$1" = interval_sec ] && as_notify
    return 0
}
as_del() { _kv_del "$AS_CONF" "$1"; }

# as_on <key> — true when the feature is on. `as_on auto_fp && do_the_thing`
as_on() { [ "$(as_get "$1")" = "1" ]; }

# as_int <key> [min] — a number, with garbage and anything below the floor
# clamped, so a hand-edited config can never busy-spin a loop.
as_int() {
    _n=$(as_get "$1"); _min=${2:-0}
    case "$_n" in ''|*[!0-9]*) _n=$(as_default "$1") ;; esac
    case "$_n" in ''|*[!0-9]*) _n=$_min ;; esac
    [ "$_n" -lt "$_min" ] && _n=$_min
    echo "$_n"
    unset _n _min
    return 0
}

# as_seed — write the whole set out, every key with its effective value. The
# config file is meant to be read and edited by hand, so it lists every setting
# rather than only the ones that differ from the default: install, first boot and
# a reset each leave a complete file behind. Stored values are kept as they are,
# and a key the file has never had (a setting a later version adds) shows up at
# its default.
#
# The values are read under the lock: a snapshot taken before it would put back the
# old value of whatever another process had just written. In one go and without a
# process per key, because every writer behind this one waits for it.
as_seed() {
    as_init
    _nl='
'
    _kv_lock "$AS_CONF"
    _sc="$_nl$(cat "$AS_CONF" 2>/dev/null)$_nl"
    _so=""
    for _k in $AS_KEYS; do
        _sv=""
        case "$_sc" in
            *"$_nl$_k="*) _sv=${_sc#*"$_nl$_k="}; _sv=${_sv%%"$_nl"*} ;;
        esac
        [ -n "$_sv" ] || _sv=$(as_default "$_k")
        _so="$_so$_k=$_sv$_nl"
    done
    printf '%s' "$_so" > "$AS_CONF.new.$$" 2>/dev/null
    [ -s "$AS_CONF.new.$$" ] && mv -f "$AS_CONF.new.$$" "$AS_CONF" 2>/dev/null
    rm -f "$AS_CONF.new.$$" 2>/dev/null
    chmod 600 "$AS_CONF" 2>/dev/null || :
    _kv_unlock "$AS_CONF"
    unset _k _nl _sc _so _sv
    return 0
}

# --- internal state -------------------------------------------------------
st_get() { _kv_get "$AS_STATE" "$1"; }
st_set() { _kv_set "$AS_STATE" "$1" "$2"; }
st_del() { _kv_del "$AS_STATE" "$1"; }

# _kv_set_multi <file> <k1> <v1> [<k2> <v2> ...] — set several keys in ONE rewrite
# of the file (one temp + mv) instead of a read-modify-write per key. Use when a
# caller sets a batch of keys back to back (e.g. import_pif.sh): one grep + one
# write for the lot, and as_set_multi reseeds the config just once instead of per
# key (as_set -> as_seed walks all AS_KEYS, so N sets = N full reseeds).
_kv_set_multi() {
    as_init
    _kvf="$1"; shift
    [ -f "$_kvf" ] || : > "$_kvf"
    _pat=""; _add=""
    while [ "$#" -ge 2 ]; do
        _pat="${_pat:+$_pat|}^$1="
        _add="$_add$1=$2
"
        shift 2
    done
    [ -n "$_pat" ] || return 0
    _kv_lock "$_kvf"
    { grep -vE "$_pat|^$" "$_kvf" 2>/dev/null; printf '%s' "$_add"; } > "$_kvf.new.$$" 2>/dev/null &&
        mv -f "$_kvf.new.$$" "$_kvf" 2>/dev/null
    rm -f "$_kvf.new.$$" 2>/dev/null
    _kv_unlock "$_kvf"
    chmod 600 "$_kvf" 2>/dev/null || :
    unset _kvf _pat _add
    return 0
}
as_set_multi() { _kv_set_multi "$AS_CONF" "$@"; as_seed; }
st_set_multi() { _kv_set_multi "$AS_STATE" "$@"; }

# --- scratch space --------------------------------------------------------
# as_tmp <name> — a path under tmp/, created on demand. Callers append $$ when
# they need a per-process file.
as_tmp() { as_init; echo "$AS_TMP/$1"; }

# --- fingerprint without a connection ---------------------------------------
# fp_rank FILE: a sortable rank, bigger is better; empty when it holds no fingerprint.
# A Pixel 6a goes first (the one that holds STRONG), then the later security patch,
# then the later build. Fixed-width fields, so a plain sort compares them.
fp_rank() {
    _rfp=$(sed -n 's/^FINGERPRINT=\(google\/.*\)/\1/p' "$1" 2>/dev/null | head -1 | tr -d '\r')
    [ -n "$_rfp" ] || return 0
    _rsp=$(sed -n 's/^SECURITY_PATCH=//p' "$1" | head -1 | tr -cd '0-9')
    _rid=$(echo "$_rfp" | cut -d/ -f4 | cut -d. -f2 | tr -cd '0-9')
    [ "${#_rsp}" = 8 ] || _rsp=00000000
    [ "${#_rid}" = 6 ] || _rid=000000
    case "$_rfp" in */bluejay:*) _r6=2 ;; *) _r6=1 ;; esac
    echo "$_r6 $_rsp $_rid"
}

# fp_newest FILE...: the path of the best one, the earlier file wins a tie.
fp_newest() {
    _best=""; _bestr=""
    for _c in "$@"; do
        _r=$(fp_rank "$_c")
        [ -n "$_r" ] || continue
        if [ -z "$_best" ] || { [ "$_r" != "$_bestr" ] &&
           [ "$(printf '%s\n%s\n' "$_r" "$_bestr" | sort | tail -1)" = "$_r" ]; }; then
            _best="$_c"; _bestr="$_r"
        fi
    done
    [ -n "$_best" ] && echo "$_best"
}

# fp_offline [force]: the server cannot be reached (or an update is being installed), so
# set the newest fingerprint the phone already has: the last download, the loaded one, or
# one shipped in the zip. Needs engine.sh, MODPATH and CONFIG_DIR.
#   0 installed    2 the loaded one is already the newest, nothing written    1 none
# "force" writes it even then, for Action.
fp_offline() {
    case "$ENGINE" in
        fork) _live="$MODPATH/custom.pif.prop" ;;
        *)    _live="$MODPATH/pif.prop" ;;
    esac
    _fo=$(fp_newest "$AS_FP_SAVED" "$_live" ${FP_ALSO:+"$FP_ALSO"} "$CONFIG_DIR/pif.prop" \
        "$MODPATH/default_pif.prop" "$MODPATH/pif_fallback_1.prop" "$MODPATH/pif_fallback_2.prop")
    [ -n "$_fo" ] || return 1
    _fof=$(sed -n 's/^FINGERPRINT=//p' "$_fo" | head -1 | tr -d '\r')
    if [ "${1:-}" != force ] &&
       [ "$_fof" = "$(sed -n 's/^FINGERPRINT=//p' "$_live" 2>/dev/null | head -1 | tr -d '\r')" ]; then
        return 2
    fi
    st_set pif_selfwrite "$(date +%s)"      # ours, not a file the user dropped in
    # Through a copy: the winner can be the very file the engine is about to replace.
    _ot=$(as_tmp "fp.$$")
    grep -E '^(MANUFACTURER|MODEL|FINGERPRINT|PRODUCT|DEVICE|SECURITY_PATCH|DEVICE_INITIAL_SDK_INT)=' \
        "$_fo" > "$_ot" 2>/dev/null
    engine_spoof_block >> "$_ot"
    engine_install_pif "$_ot"; _orc=$?
    [ "$_orc" = 0 ] && cp -f "$_ot" "$CONFIG_DIR/pif.prop" 2>/dev/null
    rm -f "$_ot"
    [ "$_orc" = 0 ] && echo "offline fingerprint: $_fof"
    return "$_orc"
}

# --- migration ------------------------------------------------------------
# Import the pre-1.0.5 layout: one marker file per toggle, loose logs and state
# in /data/adb/tricky_store. Idempotent and safe to run on every boot — once the
# old files are gone it does nothing. The old names are removed after import so
# the directory actually gets tidier instead of holding both layouts.
as_migrate() {
    _old="$AS_CFG_ROOT"
    [ -d "$_old" ] || return 0

    # marker present = the feature was switched OFF
    for _m in no_auto_fp:auto_fp no_auto_keybox:auto_keybox \
              no_auto_indicator:status_indicator no_rom_spoof_block:rom_spoof_block \
              no_spoof_patch_props:spoof_patch_props no_logcat_cleanup:logcat_cleanup \
              no_prop_unify:prop_unify; do
        if [ -f "$_old/${_m%%:*}" ]; then
            as_set "${_m#*:}" 0
            rm -f "$_old/${_m%%:*}" 2>/dev/null
        fi
    done

    # marker present = the opt-in was switched ON
    for _m in custom_keybox:custom_keybox hide_rom_markers:hide_rom_markers \
              spoof_patch_props:force_patch_props; do
        if [ -f "$_old/${_m%%:*}" ]; then
            as_set "${_m#*:}" 1
            rm -f "$_old/${_m%%:*}" 2>/dev/null
        fi
    done

    if [ -f "$_old/hourly_interval_sec" ]; then
        _iv=$(tr -dc '0-9' < "$_old/hourly_interval_sec" 2>/dev/null)
        [ -n "$_iv" ] && as_set interval_sec "$_iv" ; :
        rm -f "$_old/hourly_interval_sec" 2>/dev/null
        unset _iv
    fi

    # files that keep their shape, only their home changes
    as_init
    for _f in app_keybox.map:apps.map custom_packages:packages spoof.conf:spoof.conf \
              .imported_keyboxes:imported; do
        if [ -f "$_old/${_f%%:*}" ] && [ ! -f "$AS_DIR/${_f#*:}" ]; then
            mv -f "$_old/${_f%%:*}" "$AS_DIR/${_f#*:}" 2>/dev/null || :
        fi
        rm -f "$_old/${_f%%:*}" 2>/dev/null || :
    done

    # loose state files become one key=value file
    for _s in .fp_idx:fp_idx .kb_engine:kb_engine .custom_keybox_name:keybox_name \
              .last_log:last_log; do
        if [ -s "$_old/${_s%%:*}" ]; then
            _sv=$(head -1 "$_old/${_s%%:*}" 2>/dev/null | tr -d '\r')
            [ -n "$_sv" ] && st_set "${_s#*:}" "$_sv" ; :
            unset _sv
        fi
        rm -f "$_old/${_s%%:*}" 2>/dev/null
    done

    for _l in autopif.log:autopif.log .action_boot.log:action-boot.log \
              .action_reset.log:action-reset.log; do
        if [ -f "$_old/${_l%%:*}" ]; then
            mv -f "$_old/${_l%%:*}" "$AS_LOGS/${_l#*:}" 2>/dev/null || :
        fi
        rm -f "$_old/${_l%%:*}" 2>/dev/null || :
    done

    # leftovers from older versions: locks, half-finished downloads, a probe file
    # nothing writes any more
    rm -f "$_old/.action_probe" "$_old/.keybox.sha256" "$_old/.import.pif.prop" \
          "$_old/.ts_loop" "$_old/.teesim_loop" 2>/dev/null
    rm -f "$_old"/.keybox_fetch.* "$_old"/.pif_native.* "$_old"/.pif_asfetch.* \
          "$_old"/.netcheck.* 2>/dev/null
    # and from our own tmp/: the stamp an earlier build polled against, which
    # nothing reads now that the loop is told about a change instead
    rm -f "$AS_TMP/interval.stamp" "$AS_TMP/refresh.pid" \
          "$AS_TMP/ts_loop.pid" "$AS_TMP/teesim_loop.pid" 2>/dev/null
    # hide_webui_notice used to be off by default, and the config file spells every
    # default out: switch it on once where there is a Magisk to show the message.
    if as_magisk && [ -z "$(st_get notice_default)" ]; then
        as_set hide_webui_notice 1
        st_set notice_default 1
    fi
    as_seed
    unset _old _m _f _s _l
    return 0
}

# --- language ---------------------------------------------------------------
# The one picked in the WebUI (it writes ui_lang), otherwise the phone's.
as_lang() {
    _al=$(st_get ui_lang)
    [ -n "$_al" ] || _al=$(getprop persist.sys.locale)
    [ -n "$_al" ] || _al=$(getprop ro.product.locale)
    _al=${_al%%[-_]*}
    [ "$_al" = in ] && _al=id          # Android's old code for Indonesian
    echo "$_al"
}
# Loads the texts of that language as $T_...; none for English or an unknown one.
# "action": for the Action screen. Magisk's is a terminal, which cannot join
# Devanagari (dotted circles all over it), so that one stays English there.
as_texts() {
    AS_LANG=$(as_lang)
    [ "${1:-}" = action ] && [ "$AS_LANG" = hi ] && as_magisk && AS_LANG=en
    # shellcheck source=/dev/null
    [ -f "$MODPATH/action_lang.sh" ] && . "$MODPATH/action_lang.sh"
    return 0
}

# --- command line ---------------------------------------------------------
# The verbs run only when this file is RUN, never when it is sourced: a script
# that sources it passes its own arguments along ("$1" is still the caller's),
# so `sh status_fetch.sh manual` or `sh sync_patch.sh boot` would otherwise be
# read as a verb here. Hence a function plus a $0 check, and no bare return /
# exit, which would either error out or take the sourcing script down with it.
as_cli() {
    case "${1:-}" in
        get)        as_get "$2" "$3" ;;
        set)        as_set "$2" "$3" ;;
        del|unset)  as_del "$2" ;;
        on)         as_on "$2" ;;                  # exit status: 0 = on
        int)        as_int "$2" "$3" ;;
        state-get)  st_get "$2" ;;
        state-set)  st_set "$2" "$3" ;;
        state-multi) shift; st_set_multi "$@" ;;   # key value [key value]..., one write
        state-del)  st_del "$2" ;;
        killpi)     as_killpi ;;   # recycle the Play Integrity stack (WebUI apply)
        zygisk)     as_zygisk ;;   # its name, exit status 1 = none
        webui-notice) as_webui_notice "$2" ;;
        path)
            case "$2" in
                dir) echo "$AS_DIR" ;; config) echo "$AS_CONF" ;; state) echo "$AS_STATE" ;;
                apps) echo "$AS_APPS" ;; packages) echo "$AS_PKGS" ;; spoof) echo "$AS_SPOOF" ;;
                imported) echo "$AS_IMPORTED" ;; logs) echo "$AS_LOGS" ;; tmp) echo "$AS_TMP" ;;
                *) echo "$AS_DIR" ;;
            esac ;;
        dump)
            # every setting with its effective value — what the WebUI paints
            # from, in one shell round trip
            for _k in $AS_KEYS; do echo "$_k=$(as_get "$_k")"; done ;;
        reload)     as_notify ;;   # like `nginx -s reload`: tell the loop to re-read
        migrate)    as_init; as_migrate; as_seed ;;
        seed)       as_seed ;;
        init)       as_init ;;
    esac
}

case "$0" in *as_store.sh) as_cli "$@" ;; esac
