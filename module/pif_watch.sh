#!/system/bin/sh
# Watch the hand-placed fingerprint drop-in and adopt it automatically.
#
# A user can set a fingerprint three ways: Advanced > Import in the WebUI, the
# beta picker, or by dropping a file at /data/adb/tricky_store/pif.prop by hand.
# The first two run import_pif.sh, which flips custom_pif on + auto_fp off so the
# boot / hourly / Action refresh never fetches over the chosen identity. The
# hand-drop path had no such protection: custom_pif stayed 0, so the very next
# refresh overwrote the file. This watcher closes that gap, so a hand-placed
# pif.prop is treated exactly like an Import.
#
# The hard part is telling a HAND write apart from the module's OWN writes:
# pif_native_fetch.sh and action.sh's local fallback both cp into this same
# file, and engine_autopif / engine_enforce_spoof can touch it too. inotify
# never reports who wrote. So the module raises a "self-write" window (state key
# pif_selfwrite = epoch seconds) around every one of its own fingerprint
# operations, and an event that lands inside that window is ours and is ignored.
# A window older than SELF_TTL counts as stale (a crash that never cleared it),
# so a real hand-edit can never be eaten for good. As a second guard the handler
# remembers the bytes it last saw the module write (pif_last_auto_sha) and skips
# an event whose content still matches that.
#
# Two entry points:
#   sh pif_watch.sh start      launch the inotifyd watcher (service.sh + watchdog)
#   <events> <dir> <file>      busybox inotifyd calls this per filesystem event

case "$0" in
    */*) MODDIR=$(cd "${0%/*}" 2>/dev/null && pwd) ;;
    *)   MODDIR="$PWD" ;;
esac
[ -z "$MODDIR" ] && MODDIR="$PWD"
[ -n "$MODPATH" ] || MODPATH="$MODDIR"
export MODPATH MODDIR

CONFIG_DIR=/data/adb/tricky_store
WATCH_DIR="$CONFIG_DIR"
WATCH_NAME="pif.prop"
WATCH_FILE="$CONFIG_DIR/$WATCH_NAME"

# How long a raised self-write window stays trusted. Every module fingerprint
# op clears the window itself the moment it finishes, so this only matters if one
# crashed mid-write; 15 min is far longer than any bounded fetch, yet short
# enough that a later hand-edit is still noticed.
SELF_TTL=900

[ -f "$MODDIR/as_store.sh" ] && . "$MODDIR/as_store.sh"

_log() {
    # Android log binary is always present in this context; also keep a file copy
    # under the module's own logs so `action.sh logs` can show it.
    log -t "AlwaysStrong-pifwatch" "$*" 2>/dev/null
    [ -n "$AS_LOGS" ] && echo "$(date '+%m-%d %H:%M:%S') $*" >> "$AS_LOGS/pif-watch.log" 2>/dev/null
    return 0
}

_now() { date +%s 2>/dev/null; }

_sha() { sha256sum "$1" 2>/dev/null | cut -c1-64; }

# Find a busybox that carries the inotifyd applet.
_find_bb() {
    for _bb in /data/adb/magisk/busybox /data/adb/ksu/bin/busybox /data/adb/ap/bin/busybox \
               /data/adb/modules/busybox-ndk/system/*/busybox; do
        [ -x "$_bb" ] || continue
        if "$_bb" --list 2>/dev/null | grep -qx inotifyd; then
            echo "$_bb"; return 0
        fi
    done
    return 1
}

do_start() {
    command -v st_get >/dev/null 2>&1 || { _log "as_store not loaded; watch off"; return 0; }
    BB=$(_find_bb) || { _log "no busybox inotifyd applet; manual-pif watch unavailable"; return 0; }

    # Already running from this boot? (pid is this-boot-only, service.sh reseeds it)
    _p=$(st_get pifwatch_pid)
    case "$_p" in
        ''|*[!0-9]*) ;;
        *) if grep -q pif_watch "/proc/$_p/cmdline" 2>/dev/null; then return 0; fi ;;
    esac

    # inotifyd execs this script directly, so it needs the exec bit.
    chmod 700 "$MODDIR/pif_watch.sh" 2>/dev/null || :
    mkdir -p "$CONFIG_DIR" 2>/dev/null || :

    # Watch the directory, not the file: a `mv` into place swaps the inode and a
    # single-file watch would stop hearing it. w = close_write (cp / edit), y =
    # moved_to (mv / atomic replace). The handler filters by file name.
    "$BB" inotifyd "$MODDIR/pif_watch.sh" "$WATCH_DIR:wy" >/dev/null 2>&1 &
    st_set pifwatch_pid "$!"
    _log "manual-pif watch started on $WATCH_FILE"
    return 0
}

do_event() {
    # $1 = event letters, $2 = watched dir, $3 = subfile
    _ev="$1"; _sub="$3"
    [ "$_sub" = "$WATCH_NAME" ] || return 0
    # watch removed / self deleted: nothing to adopt
    case "$_ev" in *x*|*D*|*u*) return 0 ;; esac
    command -v st_get >/dev/null 2>&1 || return 0
    [ -s "$WATCH_FILE" ] || return 0

    _t=$(_now)

    # 1) Inside the self-write window => this is one of the module's own writes.
    #    Record its bytes as the last auto content and ignore it.
    _sw=$(st_get pif_selfwrite)
    case "$_sw" in
        ''|*[!0-9]*) ;;
        *)
            case "$_t" in
                ''|*[!0-9]*) st_set pif_last_auto_sha "$(_sha "$WATCH_FILE")"; return 0 ;;
                *) if [ "$((_t - _sw))" -lt "$SELF_TTL" ]; then
                       st_set pif_last_auto_sha "$(_sha "$WATCH_FILE")"
                       return 0
                   fi ;;
            esac
            ;;
    esac

    # 2) Same bytes the module last wrote => duplicate / our content, ignore.
    _cur=$(_sha "$WATCH_FILE")
    [ -n "$_cur" ] && [ "$_cur" = "$(st_get pif_last_auto_sha)" ] && return 0

    # 3) Must look like a fingerprint file (a prop, a finished one with only ro.*
    #    lines, or a JSON), not a half-written temp. A save can come in more than one
    #    close, so let it settle first.
    sleep 1
    [ -s "$WATCH_FILE" ] || return 0
    [ "$(head -c 256 "$WATCH_FILE" 2>/dev/null | tr -d ' \t\r\n' | cut -c1)" = "{" ] ||
        grep -qE '^[[:space:]]*(FINGERPRINT|ro\.build\.fingerprint)=[^[:space:]]' "$WATCH_FILE" 2>/dev/null || return 0

    _log "hand-placed pif.prop detected, importing like Advanced > Import"
    [ -f "$MODDIR/import_pif.sh" ] || { _log "import_pif.sh missing; cannot adopt manual pif"; return 0; }
    # Imported from a folder of its own: a second save meanwhile is a new file with an
    # event of its own, not one the import deletes along with the first.
    _in="$AS_TMP/hand.$$"
    mkdir -p "$_in" && mv -f "$WATCH_FILE" "$_in/$WATCH_NAME" || return 0
    # import_pif.sh sets custom_pif=1 + auto_fp=0, promotes it into the engine,
    # syncs the patch, and restarts the Play Integrity stack.
    _r=$(sh "$MODDIR/import_pif.sh" "$_in/$WATCH_NAME" 2>&1)
    case "$_r" in
        OK*) _log "manual pif imported: custom_pif on, auto refresh off" ;;
        *)   _log "manual pif rejected: $_r"
             # back where the user put it, and not looked at again until it changes
             st_set pif_last_auto_sha "$(_sha "$_in/$WATCH_NAME")"
             [ -e "$WATCH_FILE" ] || mv -f "$_in/$WATCH_NAME" "$WATCH_FILE" ;;
    esac
    rm -rf "$_in"
    return 0
}

case "${1:-}" in
    start|"") do_start ;;
    *)        do_event "$@" ;;
esac
