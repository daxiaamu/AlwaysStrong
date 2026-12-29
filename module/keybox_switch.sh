#!/system/bin/sh
# keybox_switch.sh: put the right keybox in place when the WebUI's custom keybox
# switch is moved. Local files only, no network, so it is done in a moment.
#
#   auto     custom keybox off. The user's own file is put aside and the saved copy of
#            the automatic one goes in. Exit 1: there is no copy, it has to be fetched.
#   custom   custom keybox on. The file that was put aside goes back in, and its name
#            is printed. Nothing is printed when there was none.
#   fetched  after keybox_fetch.sh: the label of the custom file goes, unless the
#            custom keybox was switched on again in the meantime.
MODPATH="${MODPATH:-/data/adb/modules/tricky_store}"
[ -f "$MODPATH/as_store.sh" ] || exit 1
. "$MODPATH/as_store.sh"
KB="$AS_CFG_ROOT/keybox.xml"

# put <from> <to>: never a half-written keybox, never one others can read
put() {
    ( umask 077; cp -f "$1" "$2.new.$$" ) 2>/dev/null && chmod 600 "$2.new.$$" && mv -f "$2.new.$$" "$2" && return 0
    rm -f "$2.new.$$"; return 1
}

# automatic: the keybox in place is one the module fetched itself
automatic() {
    cmp -s "$KB" "$AS_KB_SAVED" && return 0
    _h=$(sha256sum "$KB" 2>/dev/null | cut -c1-64)
    [ -n "$_h" ] || return 1
    [ "$_h" = "$(st_get kb_server_sha)" ] || [ "$_h" = "$(st_get kb_pick)" ]
}

as_init
# Two quick taps start two of these, and keybox_fetch.sh replaces the same file.
_kv_lock "$AS_KB_LOCK"
rc=0
case "${1:-}" in
    auto)
        _kv_set "$AS_CONF" custom_keybox 0      # as_set also rewrites every default, a second here
        # Not the automatic key: the user's own, picked here or copied in by hand, and
        # maybe the only copy. An Evoker key can be downloaded again, so it does not
        # take the place of a file that is already put aside.
        set --
        if [ -s "$KB" ] && ! automatic && ! { [ -n "$(st_get ek_name)" ] && [ -s "$AS_KB_CUSTOM" ]; } &&
           put "$KB" "$AS_KB_CUSTOM"; then
            _n=$(st_get keybox_name)
            set -- kb_custom_name "${_n:-keybox.xml}"
        fi
        if [ -s "$AS_KB_SAVED" ] && put "$AS_KB_SAVED" "$KB"; then
            set -- "$@" keybox_name "" ek_name ""
        else
            rc=1
        fi
        [ $# = 0 ] || st_set_multi "$@" ;;
    custom)
        _kv_set "$AS_CONF" custom_keybox 1
        if [ -s "$AS_KB_CUSTOM" ] && put "$AS_KB_CUSTOM" "$KB"; then
            _n=$(st_get kb_custom_name); _n=${_n:-keybox.xml}
            st_set_multi keybox_name "$_n" ek_name "" kb_custom_name ""
            rm -f "$AS_KB_CUSTOM"
            echo "$_n"
        fi ;;
    fetched)
        as_on custom_keybox || st_del keybox_name ;;
    *) rc=2 ;;
esac
_kv_unlock "$AS_KB_LOCK"
exit $rc
