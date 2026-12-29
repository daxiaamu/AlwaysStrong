#!/system/bin/sh
# Fetch the keybox status (e.g. "🟢🟢🟢") from the project's keybox mirror
# and prepend it to module.prop's description line so KSU/APatch/MMRL show
# the current health at a glance.
#
# Format: "description=🟢🟢🟢 <base>"   ← status first, then a space, then base
# Base text is the canonical line from description.txt (so we don't have
# to parse-and-strip arbitrary emoji prefixes — single source of truth).
#
# Called from action.sh (every press) and service.sh (hourly + first boot).
# Idempotent: only rewrites module.prop if the prefix actually changed.

URL="${STATUS_URL:-http://evoker.qzz.io/status}"
MODPATH="${MODPATH:-/data/adb/modules/tricky_store}"
PROP="$MODPATH/module.prop"
BASE_FILE="$MODPATH/description.txt"
CONFIG_DIR=/data/adb/tricky_store
[ -f "$MODPATH/as_store.sh" ] && . "$MODPATH/as_store.sh"
TIMEOUT=10   # idle timeout per downloader; the outer cap per engine is CAP
CAP=45

# mode: "manual" (action button — always writes module.prop)
#       "auto"   (service.sh hourly — skips the write when status_indicator=0)
#       "notify" (WebUI status-notification toggle ON — fetch and post ONE
#                 notification immediately, never writing the module.prop prefix,
#                 so it works even with the indicator off)
#       "strip"  (WebUI indicator OFF — rewrite description to base, no fetch)
#       "lang"   (language changed: rewrite the text around the last known status)
#       "webui"  (WebUI opened: always fetch, print the status on stdout for the
#                 status card; prefix and notification behave as in "auto")
#       "boot"   (service.sh, once per boot: same as "auto")
#
# Every valid answer is also kept in the state file (status_last). The WebUI
# status card reads that, not the module.prop prefix: the prefix is missing
# after an install/update and whenever the indicator is off, and the card then
# sat on its built-in three green checks no matter what the server said.
MODE="${1:-auto}"

[ -f "$PROP" ] || exit 1
[ -f "$BASE_FILE" ] || exit 1

# The module list text: description.txt, or the same in the user's language with the
# engine names of this build taken from it.
desc_base() {
    base=$(head -1 "$BASE_FILE" | tr -d '\r\n')
    [ -n "$base" ] || return 1
    command -v as_texts >/dev/null 2>&1 || return 0
    as_texts
    case "$base" in
        *"Lite build]"*) _dt=${T_descl:-}; _de=$(echo "$base" | sed -n 's/^[^(]*attestation (\([^)]*\)).*/\1/p') ;;
        *)               _dt=${T_desc:-};  _de=$(echo "$base" | sed -n 's/.*module\. \(.*\) bundled.*/\1/p') ;;
    esac
    [ -n "$_dt" ] && base="$_dt${_de:+ ($_de)}"
    return 0
}

# Strip mode: restore description= to the canonical base text from
# description.txt, removing any status prefix. Used by the WebUI when the
# user disables the indicator — they expect the emoji prefix to vanish from
# the module list immediately, not on the next reboot.
if [ "$MODE" = "strip" ] || [ "$MODE" = "lang" ]; then
    desc_base || exit 4
    want="description=${base}"
    # "lang": same rewrite, with the last known status kept in front
    if [ "$MODE" = "lang" ] && as_on status_indicator; then
        _sl=$(st_get status_last)
        want="description=${_sl:+$_sl }${base}"
    fi
    have=$(grep -m1 '^description=' "$PROP")
    [ "$have" = "$want" ] && exit 0
    tmp="${PROP}.tmp.$$"
    AS_DESC="$want" awk '
        !done && /^description=/ { print ENVIRON["AS_DESC"]; done=1; next }
        { print }
    ' "$PROP" > "$tmp" && [ -s "$tmp" ] && mv -f "$tmp" "$PROP"
    rm -f "$tmp"
    # "lang refresh" (picked in the WebUI): an open Magisk app keeps showing the list
    # it read at its start, so it is closed and reads it again when next opened. Not
    # `am kill`: Magisk Alpha then crashes restoring its last screen. Left alone while
    # it is installing something or running an Action.
    if [ "${2:-}" = refresh ] && as_magisk \
       && ! pgrep -f 'update-binary|module_installer|boot_patch|flash_script|/action\.sh' >/dev/null 2>&1; then
        for _p in $(magisk --sqlite "SELECT value FROM strings WHERE key='requester'" 2>/dev/null | sed -n 's/^value=//p') \
                  com.topjohnwu.magisk io.github.vvb2060.magisk io.github.huskydg.magisk; do
            am force-stop "$_p" >/dev/null 2>&1
        done
    fi
    exit 0
fi

# Auto path + user opted out of indicator → exit without touching module.prop.
# Hourly fp/keybox checks still happen in service.sh; only the visible 🟢
# prefix is gated. Manual action presses always update regardless.
if [ "$MODE" != "manual" ] && [ "$MODE" != "notify" ] && [ "$MODE" != "webui" ] && ! as_on status_indicator && ! as_on status_notify; then
    exit 0
fi

BB=""
for p in /data/adb/modules/busybox-ndk/system/*/busybox /data/adb/magisk/busybox /data/adb/ksu/bin/busybox /data/adb/ap/bin/busybox; do
    [ -f "$p" ] && BB="$p" && break
done

# Prefer the bundled native rustls fetcher: busybox wget's TLS stalls on the
# status/keybox CDN. asfetch with no -o writes the body straight to stdout.
SELF_DIR=$(cd "${0%/*}" 2>/dev/null && pwd)
[ -z "$SELF_DIR" ] && SELF_DIR="${MODPATH:-/data/adb/modules/tricky_store}"
case "$(uname -m)" in
    aarch64)       SF_ABI=arm64-v8a ;;
    armv7*|armv8l) SF_ABI=armeabi-v7a ;;
    x86_64)        SF_ABI=x86_64 ;;
    i?86)          SF_ABI=x86 ;;
    *)             SF_ABI="" ;;
esac
ASFETCH="$SELF_DIR/bin/$SF_ABI/asfetch"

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

# No single downloader is reliable across devices (asfetch fails to connect on
# some, busybox wget stalls on the mirror CDN on others) — try each in turn and
# take the first non-empty body.
get_status() {
    if [ -n "$SF_ABI" ] && [ -x "$ASFETCH" ]; then
        _b=$(bounded "$CAP" "$ASFETCH" -T "$TIMEOUT" "$URL" 2>/dev/null | tr -d '\r\n' | head -c 64)
        [ -n "$_b" ] && { echo "$_b"; return 0; }
    fi
    if [ -n "$BB" ]; then
        _b=$(bounded "$CAP" "$BB" wget -q -T "$TIMEOUT" -O - "$URL" 2>/dev/null | tr -d '\r\n' | head -c 64)
        [ -n "$_b" ] && { echo "$_b"; return 0; }
    fi
    if command -v curl >/dev/null 2>&1; then
        _b=$(bounded "$CAP" curl -fsSL --connect-timeout 15 --speed-limit 1 --speed-time "$TIMEOUT" --max-time 40 "$URL" 2>/dev/null | tr -d '\r\n' | head -c 64)
        [ -n "$_b" ] && { echo "$_b"; return 0; }
    fi
    if command -v wget >/dev/null 2>&1; then
        _b=$(bounded "$CAP" wget -q -T "$TIMEOUT" -O - "$URL" 2>/dev/null | tr -d '\r\n' | head -c 64)
        [ -n "$_b" ] && { echo "$_b"; return 0; }
    fi
    return 1
}

# --- which Evoker key a custom keybox is -------------------------------------
# /status speaks for the keybox the mirror hands out. With a custom keybox that is
# somebody else's verdict, so the keybox is looked up in the site's index by the
# serial of its own certificates and, when it is one of the listed keys, that key's
# name and grade are used. Only the index is downloaded, nothing about the keybox
# leaves the phone.
#   state: ek_id = the serials last looked up, ek_name = the key they belong to
INDEX_URL="${KEYS_URL:-https://evoker.qzz.io/keys.json}"

# Serial of the first certificate of every chain (the ones that belong to this
# keybox alone; the rest are Google's and shared), hex as the index writes it.
kb_serials() {
    tr -d '\r' < "$1" 2>/dev/null | awk '{ gsub(/</,"\n<"); gsub(/-----/,"\n-----\n"); print }' | awk '
        /<CertificateChain/ { w=1 }
        /^BEGIN CERTIFICATE/ { if (w) { c=1; w=0; b="" } next }
        /^END CERTIFICATE/ { if (c) print substr(b,1,88); c=0; next }
        c { gsub(/[^A-Za-z0-9+\/=]/,""); b=b $0 }' |
    while read -r _c; do
        # SEQUENCE, SEQUENCE, [0] version, INTEGER <length> <serial>
        _h=$(echo "$_c" | base64 -d 2>/dev/null | od -An -v -tx1 | tr -d ' \n' |
            sed -nE 's/^30(82....|81..)30(82....|81..)(a0030201..)?02([0-7].)(.*)$/\4 \5/p')
        [ -n "$_h" ] || continue
        echo "${_h#* }" | cut -c1-$((0x${_h%% *} * 2)) | sed 's/^0*//'
    done
}

# get_index <file>: the whole index, or nothing. A cut-off download would read as
# "not one of ours".
get_index() {
    for _e in asfetch bb curl wget; do
        rm -f "$1"
        case "$_e" in
            asfetch) [ -n "$SF_ABI" ] && [ -x "$ASFETCH" ] && bounded 30 "$ASFETCH" -T "$TIMEOUT" -o "$1" "$INDEX_URL" ;;
            bb)      [ -n "$BB" ] && bounded 30 "$BB" wget -q -T "$TIMEOUT" -O "$1" "$INDEX_URL" ;;
            curl)    command -v curl >/dev/null 2>&1 && bounded 30 curl -fsSL --connect-timeout 15 -o "$1" "$INDEX_URL" ;;
            wget)    command -v wget >/dev/null 2>&1 && bounded 30 wget -q -T "$TIMEOUT" -O "$1" "$INDEX_URL" ;;
        esac >/dev/null 2>&1
        case "$(head -c 1 "$1" 2>/dev/null)$(tail -c 8 "$1" 2>/dev/null | tr -d ' \r\n' | tail -c 1)" in "[]") return 0 ;; esac
    done
    rm -f "$1"
    return 1
}

# find_key <index> <serials> <sha256>: "<status>|<dots>|<name>" of the entry that
# holds these serials. The site sometimes lists only one chain's, so the entry with
# most of them is taken, and the identical file (or a listed copy of it) wins.
find_key() {
    tr -d '\r\n' < "$1" | awk '{ gsub(/[{}]/,"\n&\n"); print }' | EK_IDS="$2" EK_SHA="$3" awk '
        function val(k,  v) {
            if (!match(top, "\"" k "\"[ ]*:[ ]*\"[^\"]*\"")) return ""
            v=substr(top,RSTART,RLENGTH); sub(/^"[^"]*"[ ]*:[ ]*"/,"",v); sub(/"$/,"",v); return v }
        BEGIN { n=split(ENVIRON["EK_IDS"],id," "); sha=ENVIRON["EK_SHA"] }
        /^[{]/ { if (++d==1) { top=""; all="" } next }
        /^[}]/ {
            if (d--!=1) next
            c=0; for (i=1;i<=n;i++) if (index(top,"\"" id[i] "\"")) c++
            if (sha!="" && index(all,"\"" sha "\"")) c=n+1
            if (c>best) { best=c; r=val("status") "|" val("dots") "|" val("filename") }
            next }
        d { all=all $0; if (d==1) top=top $0 }
        END { if (r!="") print r }'
}

# Prints the grade to show for a custom keybox. 0 = printed, 1 = not a listed key
# (nothing is known about it), 2 = the site did not answer,
# 3 = a listed key the site has not graded yet, so there is nothing to claim.
custom_status() {
    _ck="$CONFIG_DIR/keybox.xml"
    _ids=$(kb_serials "$_ck" | sort -u | tr '\n' ' ' | sed 's/ $//')
    if [ -z "$_ids" ]; then st_set ek_id ""; st_set ek_name ""; return 1; fi
    if [ "$_ids" != "$(st_get ek_id)" ]; then st_set ek_name ""; fi
    mkdir -p "$AS_TMP" 2>/dev/null
    _ix="$AS_TMP/index.$$"
    get_index "$_ix" || return 2            # cannot tell whose it is
    _r=$(find_key "$_ix" "$_ids" "$(sha256sum "$_ck" 2>/dev/null | cut -c1-64)")
    rm -f "$_ix"
    _nm=${_r##*"|"}; _nm=${_nm%.xml}
    case "$_nm" in *[!A-Za-z0-9._\ \(\)-]*) _nm="" ;; esac
    st_set ek_name "$_nm"      # (the "|" above are quoted for mksh, a bare one is a pattern there)
    st_set ek_id "$_ids"
    [ -n "$_nm" ] || return 1
    _d=${_r#*"|"}; _d=${_d%%"|"*}
    if [ -z "$_d" ]; then
        case "${_r%%"|"*}" in
            strong) _d="🟢🟢🟢" ;;
            valid)  return 3 ;;
            *)      _d="🔴🔴🔴" ;;
        esac
    fi
    echo "$_d"
}

# --- optional status notification (opt-in: status_notify, default off) -------
# Post one self-replacing notification with the current integrity level whenever
# the server status CHANGES (hourly auto) or on every Action (manual). Off unless
# the WebUI Advanced toggle turns it on, and hourly is the only timer (no extra
# polling). MUST be posted as the Shell user (uid 2000): a notification posted by
# root for com.android.shell is accepted by the command but silently never shown.
_nq() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

# The active keybox's type, for the notification body:
#   "RKP · <brand>"  an RKP keybox (carries a provisioned manufacturer)
#   "Hardware key"   a device/hardware keybox (no RKP manufacturer), or one
#                    asfetch cannot read as RKP
#   "No key"         no keybox in place
_keybox_label() {
    _kb="$CONFIG_DIR/keybox.xml"
    [ -s "$_kb" ] || { echo "No key"; return 0; }
    _brand=""
    if [ -n "$SF_ABI" ] && [ -x "$ASFETCH" ]; then
        _brand=$("$ASFETCH" rkp-brand "$_kb" 2>/dev/null | head -1 | tr -d '\r\n')
    fi
    case "$_brand" in ""|*[!A-Za-z0-9._\ -]*) _brand="" ;; esac
    [ "${#_brand}" -gt 32 ] && _brand=""
    if [ -n "$_brand" ]; then
        echo "RKP · $_brand"
    else
        echo "Hardware key"
    fi
}

status_notify() {   # $1 = status string (emoji dots, already validated)
    # A WebUI open only refreshes the status card; it must not post (or consume
    # the change, which would then suppress the next hourly notification).
    [ "$MODE" = "webui" ] && return 0
    # "notify" is the explicit WebUI toggle-on trigger: post regardless of the
    # stored flag (which may not have been flushed yet when this fires).
    [ "$MODE" = "notify" ] || as_on status_notify || return 0
    command -v cmd >/dev/null 2>&1 || return 0
    _s="$1"
    _last=$(st_get status_notify_last 2>/dev/null)
    # auto (hourly): only when it changed; manual (Action) / notify (toggle): always
    if [ "$MODE" != "manual" ] && [ "$MODE" != "notify" ] && [ "$_s" = "$_last" ]; then
        return 0
    fi
    _n=$(printf '%s' "$_s" | sed 's/🟢/G/g' | tr -cd 'G' | wc -c | tr -d ' ')
    case "$_n" in
        3) _lv="STRONG" ;;
        2) _lv="DEVICE" ;;
        1) _lv="BASIC" ;;
        *) _lv="CHANGE KEY" ;;
    esac
    _title="$_s  $_lv"
    _text="$(_keybox_label) · $(date '+%H:%M')"
    # fixed tag "as_status" => each post replaces the previous one
    su 2000 -c "cmd notification post -S bigtext -t $(_nq "$_title") as_status $(_nq "$_text")" \
        >/dev/null 2>&1
    # record only after attempting the post, so a failed post is retried next time
    st_set status_notify_last "$_s"
}

new=""; _ungraded=""
# A green key keybox_fetch.sh picked over the mirror's own (kb_pick) is graded the
# same way: /status is about the mirror's.
if { as_on custom_keybox || [ -n "$(st_get kb_pick)" ]; } && [ -s "$CONFIG_DIR/keybox.xml" ]; then
    new=$(custom_status)
    case $? in
        # What was recorded last stays. Nothing recorded: the key is a new one, and
        # the dots in the module list are still the previous key's.
        2) [ -z "$(st_get status_last)" ] || exit 3
           _ungraded=1 ;;
        3) _ungraded=1 ;;
        # The user's own key and not one of the site's: /status is about the mirror's
        # key, so its three greens would be a claim nobody made about this one.
        # Nor about a picked key the site no longer lists: have the list read again.
        1) _ungraded=1
           as_on custom_keybox || st_del kb_pick_for ;;
    esac
elif [ -n "$(st_get ek_id)$(st_get ek_name)" ]; then
    st_del ek_id; st_del ek_name
fi
if [ -z "$_ungraded" ]; then
[ -n "$new" ] || new=$(get_status)
[ -z "$new" ] && exit 3
# The answer is a row of status dots and nothing else. It arrives over plain
# HTTP and is written into module.prop and the state file, so anything that is
# not made of the known dots is dropped here, before any of that happens: a
# captive portal's login page, an error body, or a crafted line. (A body with a
# literal backslash-n used to reach `awk -v` below, which expands it into a real
# newline, and so added whole lines of the sender's choosing to module.prop.)
_vs=$(printf '\357\270\217')      # U+FE0F, the emoji variation selector
_rest=$(printf '%s' "$new" | sed -e 's/🟢//g' -e 's/🔴//g' -e 's/🟡//g' -e 's/🟠//g' \
    -e 's/🔵//g' -e 's/🟣//g' -e 's/🟤//g' -e 's/⚫//g' -e 's/⚪//g' -e "s/$_vs//g")
[ -n "$_rest" ] && exit 3
case "$new" in *🟢*|*🔴*|*🟡*|*🟠*|*🔵*|*🟣*|*🟤*|*⚫*|*⚪*) ;; *) exit 3 ;; esac

status_notify "$new"
fi
[ "$(st_get status_last 2>/dev/null)" = "$new" ] || st_set status_last "$new"
[ "$MODE" = "webui" ] && echo "$new"

desc_base || exit 4

# Write the visible 🟢 prefix into module.prop only when the indicator is on
# (a manual Action press always writes, as before). The "notify" mode never
# writes, and the auto path with the indicator off fetched purely to drive the
# notification above, so neither re-stamps the prefix the user chose to hide.
if [ "$MODE" = "manual" ] || { [ "$MODE" != "notify" ] && as_on status_indicator; }; then
    want="description=${new:+$new }${base}"
    have=$(grep -m1 '^description=' "$PROP")

    [ "$have" = "$want" ] && exit 0

    # Atomic rewrite: produce full file in tmp, swap in.
    tmp="${PROP}.tmp.$$"
    AS_DESC="$want" awk '
        !done && /^description=/ { print ENVIRON["AS_DESC"]; done=1; next }
        { print }
    ' "$PROP" > "$tmp" && [ -s "$tmp" ] && mv -f "$tmp" "$PROP"
    rm -f "$tmp"
fi
