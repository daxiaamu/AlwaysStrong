#!/system/bin/sh
# AlwaysStrong action button.
# Shows each step progressively with status feedback.

case "$0" in
    */*) MODPATH=$(cd "${0%/*}" 2>/dev/null && pwd) ;;
    *)   MODPATH="$PWD" ;;
esac
[ -z "$MODPATH" ] && MODPATH="$PWD"
cd "$MODPATH" 2>/dev/null

# Hop into the manager's busybox ash before doing anything else. Magisk used to
# run action.sh inside its own ash, but newer Magisk Alpha builds (app 96221b69+)
# start it with /system/bin/sh — mksh — and the `set +o standalone` below is a
# special-builtin error there: mksh exits on it, silently (stderr is discarded),
# and the Action screen sits black with no output at all. Everything below is
# written for ash, so re-exec once under the first busybox we find (AS_ASH marks
# the hop; the exported env — AS_FAST, the "logs" argument — survives exec).
# With no busybox at all we stay put and only flip standalone if this shell
# knows the option.
if [ -z "$AS_ASH" ]; then
    for bb in /data/adb/magisk/busybox /data/adb/ksu/bin/busybox /data/adb/ap/bin/busybox \
              /data/adb/modules/busybox-ndk/system/*/busybox; do
        if [ -x "$bb" ]; then
            export AS_ASH=1
            exec "$bb" sh "$MODPATH/action.sh" "$@"
        fi
    done
fi
(set +o standalone) 2>/dev/null && set +o standalone
unset ASH_STANDALONE

# Boot auto-press sets AS_FAST=1: all the sleeps below are cosmetic progress
# pacing for the WebUI/terminal, and nothing is watching the output at boot, so
# skip them to reach STRONG as soon as the device is up. Every sleep in this
# script is UI-only (fetches are bounded by `timeout`, not sleep), and the helper
# scripts it calls run in their own `sh` and keep their real retry delays.
if [ "${AS_FAST:-0}" = "1" ]; then
    sleep() { :; }
else
    # Manual WebUI/terminal tap: the per-step sleeps below are only cosmetic
    # progress pacing and add up to ~12s of pure idle between the fast steps.
    # Cap each to a fraction of a second so Action feels responsive. The real
    # fetches are bounded by `timeout`, not sleep, so this never cuts short work.
    sleep() { command sleep 0.2 >/dev/null 2>&1 || :; }
fi

# `action.sh logs` — dump a diagnostic bundle for a GitHub issue and exit.
if [ "$1" = "logs" ] && [ -x "$MODPATH/collect_logs.sh" ]; then
    p=$(sh "$MODPATH/collect_logs.sh")
    echo "log written to: $p"
    exit 0
fi

CONFIG_DIR=/data/adb/tricky_store
LINE="========================="
VER=$(grep -m1 '^version=' "$MODPATH/module.prop" 2>/dev/null | cut -d= -f2-)
# A non-release build carries its tag in module.prop: v1.0.4 (74-abc1234-nightly).
# The header is three lines on a phone screen, so keep the plain version.
VER=${VER%% (*}

# Texts below are English, ${T_x:-...} is the user's language when there is one.
# row2 ICON TEXT NAME: the name comes first where the text is read from the right.
_rm=""
row2() { if [ -n "$_rm" ]; then row "$1" "$3 $2"; else row "$1" "$2 $3"; fi; }
row() { echo "$_rm    $1   $2"; }

# --- Header first: print BEFORE any init that might hang or fail. ---
# A blank Action screen means nothing reached stdout. Print the banner as the
# very first thing so the user always knows the script started.
echo ""
echo "  $LINE"
row "🔒" "AlwaysStrong  ${VER}"
echo "  $LINE"
echo ""

_au=$(sed -n 's/^author=//p' "$MODPATH/module.prop" 2>/dev/null)
case "$_au" in *[Ee]vokerr*) ;; *)
  row "⚠️" "UNOFFICIAL BUILD"
  row "⚠️" "Original author removed."
  row "⚠️" "Official: gitlab.com/Evokerr/AlwaysStrong"
  row "⚠️" "          t.me/keyboxstrong"
  echo ""
;; esac

# Our own settings/state/logs (one directory, see as_store.sh).
[ -f "$MODPATH/as_store.sh" ] && . "$MODPATH/as_store.sh" && as_init
: "${AS_LOGS:=/data/adb/tricky_store/alwaysstrong/logs}"
command -v as_texts >/dev/null 2>&1 && as_texts action
# Arabic is stored in the order it is seen, U+202D keeps a manager that would
# reorder it from doing so.
[ "${AS_LANG:-}" = ar ] && _rm=$(printf '\342\200\255')
mkdir -p "$AS_LOGS" 2>/dev/null

# --- ABI + fetchers ---
case "$(uname -m)" in
    aarch64)        ABI=arm64-v8a ;;
    armv7*|armv8l)  ABI=armeabi-v7a ;;
    x86_64)         ABI=x86_64 ;;
    i?86)           ABI=x86 ;;
    *)              ABI="" ;;
esac
ASFETCH=""
[ -n "$ABI" ] && [ -x "$MODPATH/bin/$ABI/asfetch" ] && ASFETCH="$MODPATH/bin/$ABI/asfetch"
BB=""
for bb in /data/adb/magisk/busybox /data/adb/ksu/bin/busybox /data/adb/ap/bin/busybox \
          /data/adb/modules/busybox-ndk/system/*/busybox; do
    [ -x "$bb" ] && BB="$bb" && break
done
# toybox sed (AOSP default) can lack -i on older devices; prefer busybox sed,
# which always supports in-place edits, when we have it.
SED_I="sed -i"
[ -n "$BB" ] && SED_I="$BB sed -i"

# bounded SECS cmd... -- run cmd under a hard wall-clock cap. A fetcher that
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
# Caps are set for "definitely dead", never for "slow": each downloader's own
# -T is an IDLE timeout (asfetch, busybox wget, wget) or is paired with a speed
# floor (curl), so a slow link that keeps delivering bytes is never cut off; the
# outer cap only backstops a process that is stuck entirely.

# --- Zygisk ---
# The fingerprint is applied by a Zygisk library. With no Zygisk to load it,
# everything below succeeds and nothing passes, so say it before anything else.
# (The Lite line ships no library and needs none.)
NO_ZYGISK=0
if [ -n "$(ls "$MODPATH"/zygisk/*.so 2>/dev/null)" ] && command -v as_zygisk >/dev/null 2>&1 &&
   ! as_zygisk >/dev/null 2>&1; then
    NO_ZYGISK=1
    row "❗" "${T_z1:-Zygisk not found, no STRONG}"
    row "📦" "${T_z2:-install Zygisk Next first}"
    row "  " "${T_z3:-(or any Zygisk fork)}"
    row "🔄" "${T_z4:-then reboot and tap Action again}"
    echo ""
    sleep 1
fi

# --- Play Integrity engine adapter ---
# Which prop file the zygisk reads, and what its spoof flags are called, is all
# that differs between the two builds. engine.sh owns it; everything below is
# identical in both.
if [ -f "$MODPATH/engine.sh" ]; then
    . "$MODPATH/engine.sh"
else
    row "❌" "engine.sh missing"
    row "❌" "${T_e2:-broken install, reflash the module}"
    exit 1
fi

# asfetch first (connects IPv4-first, works on IPv6-only-DNS networks); fall
# through to busybox wget / curl if it ever fails on a host.
dl_out() {
    if [ -n "$ASFETCH" ]; then bounded 120 $ASFETCH -T 20 "$1" 2>/dev/null && return 0; fi
    if [ -n "$BB" ]; then bounded 120 $BB wget -q -T 20 -O - "$1" 2>/dev/null && return 0; fi
    if command -v curl >/dev/null 2>&1; then bounded 120 curl -fsSL --connect-timeout 15 --speed-limit 1 --speed-time 20 --max-time 110 "$1" 2>/dev/null && return 0; fi
    if command -v wget >/dev/null 2>&1; then bounded 120 wget -q -T 20 -O - "$1" 2>/dev/null && return 0; fi
    return 1
}
dl_to() {
    if [ -n "$ASFETCH" ]; then rm -f "$1"; bounded 600 $ASFETCH -T 60 -o "$1" "$2" 2>/dev/null; [ -s "$1" ] && return 0; fi
    if [ -n "$BB" ]; then rm -f "$1"; bounded 600 $BB wget -q -T 60 -O "$1" "$2" 2>/dev/null; [ -s "$1" ] && return 0; fi
    if command -v curl >/dev/null 2>&1; then rm -f "$1"; bounded 600 curl -fsSL --connect-timeout 15 --speed-limit 1 --speed-time 60 --max-time 590 -o "$1" "$2" 2>/dev/null; [ -s "$1" ] && return 0; fi
    if command -v wget >/dev/null 2>&1; then rm -f "$1"; bounded 600 wget -q -T 60 -O "$1" "$2" 2>/dev/null; [ -s "$1" ] && return 0; fi
    return 1
}

row "⏳" "${T_init:-initializing...}"
sleep 3

# --- Step 1: Target list ---
# `pm list packages` can stall while PackageManager is busy — cap it (an old
# phone with hundreds of apps legitimately takes ~30 s here).
[ -x "$MODPATH/build_target_txt.sh" ] && \
    bounded 180 sh "$MODPATH/build_target_txt.sh" "$CONFIG_DIR/target.txt" >/dev/null 2>&1
TGT_N=$(grep -cvE '^[[:space:]]*$' "$CONFIG_DIR/target.txt" 2>/dev/null)
row "🎯" "${TGT_N:-0} ${T_apps:-apps} > target"
sleep 1

# --- Step 2: Keybox ---
# Custom-keybox mode (WebUI toggle): user supplied their own keybox, so we do
# NOT fetch/overwrite it. Keep the note short.
if as_on custom_keybox; then
    if [ -s "$CONFIG_DIR/keybox.xml" ] && head -c 4096 "$CONFIG_DIR/keybox.xml" | grep -q "Keybox"; then
        _kn=$(st_get keybox_name 2>/dev/null)
        row "🔑" "${T_ckb:-custom keybox}${_kn:+: ${_kn%.xml}}"
        _ek=$(st_get ek_name 2>/dev/null)
        [ -n "$_ek" ] && [ "$_ek" != "${_kn%.xml}" ] && row2 "🔎" "${T_match:-matches}" "$_ek"
        row "💡" "${T_auto:-disable in webui for auto}"
    else
        row "❗" "${T_ckb_no:-custom keybox not set}"
    fi
elif [ -x "$MODPATH/keybox_fetch.sh" ]; then
    # "keybox ok" used to mean "a keybox-looking file exists" — but a fresh
    # install seeds the upstream demo keybox (public, never STRONG) just so the
    # engine has a file, so with no internet the very first tap said "ok" over a
    # keybox that cannot work. Now the mirror is the judge: ask it every tap.
    #
    # 1. Quick reachability probe (ICMP, then DNS for networks that drop ping):
    #    offline is reported as offline, with no fetch attempt — keybox_fetch's
    #    four downloaders would otherwise spend up to ~80 s of idle timeouts.
    # 2. Online: run the fetch synchronously (bounded — an unbounded fetch here
    #    is what left the Action on a blank screen). Its exit code is the verdict:
    #    0 = new keybox written, 2 = the file on disk IS what the mirror serves,
    #    1 = the mirror could not be reached / rejected the payload.
    row "🔑" "${T_kb_chk:-checking keybox...}"
    net_ok() {
        bounded 4 ping -c1 -W2 1.1.1.1 >/dev/null 2>&1 && return 0
        bounded 4 ping -c1 -W2 8.8.8.8 >/dev/null 2>&1 && return 0
        _h=$(echo "${KEYBOX_BASE_URL:-http://evoker.qzz.io}" | sed -e 's#^[a-z]*://##' -e 's#/.*##' -e 's#:.*##')
        [ -n "$BB" ] && bounded 5 "$BB" nslookup "$_h" >/dev/null 2>&1 && return 0
        return 1
    }
    if ! net_ok; then
        row "❗" "${T_net1:-no internet, keybox not fetched}"
        row "🌐" "${T_net2:-connect and tap again (or hourly)}"
    else
        bounded 400 sh "$MODPATH/keybox_fetch.sh" >/dev/null 2>&1
        _rc=$?
        _kn=$(st_get kb_server_name 2>/dev/null)
        case "$_rc" in
            0) row "🔑" "${T_kb_new:-new keybox}${_kn:+: $_kn}" ;;
            2) row "🔑" "${_kn:-keybox} ${T_ok:-ok}" ;;
            *) row "❗" "${T_kb_fail:-keybox fetch failed}"
               if [ -s "$CONFIG_DIR/keybox.xml" ] && head -c 4096 "$CONFIG_DIR/keybox.xml" | grep -q "Keybox"; then
                   row "🌐" "${T_srv1:-server unreachable, kept the current one}"
               else
                   row "🌐" "${T_srv2:-server unreachable, no keybox yet}"
               fi ;;
        esac
    fi
else
    row "❗" "${T_kb_na:-keybox fetch not available}"
fi
sleep 1

# --- Manufacturer Matcher ----------------------------------------------------
# A separate module that reports the RKP keybox's OEM as the manufacturer. When it
# is installed, have it follow the keybox we just checked and say what it reports.
if [ -f "$MODPATH/matcher_sync.sh" ]; then
    _mm=$(MODPATH="$MODPATH" bounded 20 sh "$MODPATH/matcher_sync.sh" 2>/dev/null)
    case "$_mm" in
        OK*) row2 "🔗" "${T_sync:-synced with}" "Manufacturer Matcher"
             [ "$_mm" != OK ] && row2 "🏭" "${T_mfr:-reporting as}" "${_mm#OK }"
             sleep 1 ;;
    esac
fi

# Raise the self-write window so pif_watch.sh does not treat our own fingerprint
# fetch / local fallback writes to $CONFIG_DIR/pif.prop as a hand-placed pif.
# Dropped once the fingerprint + patch work below is done.
command -v st_set >/dev/null 2>&1 && st_set pif_selfwrite "$(date +%s)"

if [ "$ENGINE" = "none" ]; then
# PIF-less "Lite" line: no fingerprint spoof of our own. If the user runs a
# standalone PlayIntegrityFork, sync its fingerprint into the attested identity and
# re-assert the STRONG spoof flags it resets; otherwise it's attestation + keybox only.
# lite_pif_sync identifies the standalone module (only real PlayIntegrityFork /
# PlayIntegrityFix inject-s qualify — an id-squatting keystore toolkit is left
# alone) and prints the kind. Report exactly what it synced, or fall back to the
# plain PIF-less message.
# On Lite the standalone PIF owns the fingerprint (AlwaysStrong only mirrors it into
# the attested identity), so point the user at that module's own WebUI to change it.
_synced=$(bounded 180 sh "$MODPATH/lite_pif_sync.sh" 2>/dev/null)
case "$_synced" in
    "OK fork")   row2 "🔗" "${T_sync:-synced with}" "PlayIntegrityFork"
                 row2 "🔧" "${T_fpset:-set fingerprint in}" "Fork WebUI" ;;
    "OK inject") row2 "🔗" "${T_sync:-synced with}" "PlayIntegrityFix (inject)"
                 row2 "🔧" "${T_fpset:-set fingerprint in}" "inject WebUI" ;;
    *)           row "🚫" "${T_lite1:-PIF-less build}"
                 row "🔒" "${T_lite2:-attestation + keybox only}" ;;
esac
sleep 1
else
# --- Step 3: Fingerprint ---
# Three sources, tried in order: our native crawl, upstream's own fetcher, then
# the two shipped static props. Each hands its result to the engine adapter, so
# whichever lands ends up in the file this build's zygisk reads, with that
# engine's STRONG flags applied. A failed primary shows once as "trying with
# fallback".
if as_on custom_pif; then
# User imported their own fingerprint (Advanced > Import) — the pif counterpart
# of a custom keybox. Do NOT fetch/overwrite it; just report which pif is loaded.
# The patch (Step 4) and model (Step 5) rows below still read it via pick_pif.
_pn=$(st_get pif_name 2>/dev/null)
_pm=$(st_get pif_model 2>/dev/null)
row "🧬" "${T_cpif:-custom pif, skip fetch}"
[ -n "$_pm" ] && row "📱" "$_pm"
[ -n "$_pn" ] && row "📄" "$_pn"
row "💡" "${T_fpauto:-enable fingerprint in webui for auto}"
else
FP_OK=0
FP_SRC=""

# apply_pif SRC.prop — hand a fingerprint prop to the engine adapter, which
# knows where its own zygisk reads from and which spoof-flag names it wants.
apply_pif() { engine_install_pif "$1"; }

# 1. native crawl (PRIMARY) — the same Google servers upstream uses, driven
#    through asfetch. The multi-page crawl runs ~20-25s on a cold network, so a
#    tight bound just forces the fallback on every tap. Gate on the EXIT CODE:
#    it is 0 only when the engine accepted a fresh fingerprint — a stale file
#    must not count as success.
#    The fetcher reports three outcomes (same contract as keybox_fetch.sh):
#      0  a new fingerprint was fetched and installed
#      2  the server is serving the identity that is already live, so nothing
#         was written at all
#      *  the fetch/parse/install failed
#    2 counts as OK on purpose. Treating it as a failure would run upstream's
#    the offline step below, i.e. reinstall or even
#    install a DIFFERENT fingerprint over a perfectly current one: the exact
#    churn this is meant to stop. The tap still forces the real network check;
#    only the pointless reinstall is skipped.
row "🌐" "${T_fp_get:-fetching fingerprint...}"
if [ -x "$MODPATH/pif_native_fetch.sh" ]; then
    bounded "$ENGINE_NATIVE_TIMEOUT" sh "$MODPATH/pif_native_fetch.sh" \
        >"$AS_LOGS/autopif.log" 2>&1
    case "$?" in
        0) FP_OK=1; FP_SRC="native" ;;
        2) FP_OK=1; FP_SRC="current" ;;
    esac
fi

# 2. OFFLINE: the server was not reached, so set the newest fingerprint the phone
#    already has: the last download (saved by pif_native_fetch.sh), the loaded one, or
#    one shipped in the zip (fp_offline in as_store.sh).
# One may have been imported while the download was failing: it stays.
[ "$FP_OK" = 0 ] && as_on custom_pif && { FP_OK=1; FP_SRC="custom"; }
if [ "$FP_OK" = 0 ]; then
    echo "offline: setting the newest saved fingerprint" >>"$AS_LOGS/autopif.log"
    fp_offline force >>"$AS_LOGS/autopif.log" 2>&1 && { FP_OK=1; FP_SRC="offline"; }
fi

if [ "$FP_OK" = 0 ]; then
    row "🔄" "${T_fp_fb:-trying with fallback}"
    sleep 1

    # 3. nothing usable on the phone: upstream's own fetcher (FALLBACK), whichever engine is installed.
    #    Bounded so its crawl can't freeze the Action. `timeout` takes a command,
    #    not a shell function, so this re-enters a subshell — and the engine
    #    functions read $MODPATH / $CONFIG_DIR / $SED_I, which are plain shell
    #    variables here. They have to go through the environment; without the
    #    prefix the subshell sees them empty and the fallback never runs.
    MODPATH="$MODPATH" CONFIG_DIR="$CONFIG_DIR" SED_I="$SED_I" \
        bounded "$ENGINE_AUTOPIF_TIMEOUT" \
        sh -c '. "$MODPATH/engine.sh"; engine_autopif' \
        >>"$AS_LOGS/autopif.log" 2>&1 && FP_OK=1
    [ "$FP_OK" = 1 ] && FP_SRC="pif"
fi

# "up to date" is its own row, not a silent "ok": the tap DID reach the server,
# and the honest answer is that the fingerprint there had not moved, so nothing
# was reinstalled. Without it a user who taps Action to force a refresh sees the
# same "fingerprint ok" either way and cannot tell a fetch from a no-op.
case "$FP_SRC" in
    pif|native) row "🌐" "${T_fp_ok:-fingerprint ok}" ;;
    current)    row "🌐" "${T_fp_cur:-fingerprint up to date}" ;;
    offline)    row "🌐" "${T_fp_off:-fingerprint set (offline)}" ;;
    custom)     row "🧬" "${T_cpif:-custom pif, skip fetch}" ;;
    *)          row "❗" "${T_fp_fail:-fingerprint failed}" ;;
esac
fi
sleep 1

# --- Step 4: Spoof settings + security patch ---
# Re-enforced even when the fetch above already did it: a user or an upstream
# script can edit the prop between taps. Unconditional HERE on purpose, also on
# the "up to date" path: a tap is the user explicitly asking the module to put
# everything back in order, and it is the one escape hatch when a flag went
# wrong, so it must never become a no-op. The hourly pass is the opposite case
# (nobody asked, nothing changed) and only enforces when a flag has actually
# drifted (see fp_spoof_drift in service.sh).
engine_enforce_spoof

PATCH=""
[ -f "$MODPATH/sync_patch.sh" ] && PATCH=$(sh "$MODPATH/sync_patch.sh" boot 2>/dev/null)

pick_pif() {
    # Module dir first: it holds the engine's ACTIVE pif for every source (auto,
    # beta, Import). $CONFIG_DIR/pif.prop is only the last auto-fetch and is stale
    # after an Import / beta pick, so it must not shadow the module-dir file.
    for f in "$MODPATH/custom.pif.prop" "$MODPATH/pif.prop" \
             "$CONFIG_DIR/custom.pif.prop" "$CONFIG_DIR/pif.prop"; do
        [ -s "$f" ] && { echo "$f"; return 0; }
    done
    return 1
}
PIF=$(pick_pif)
# Device identity straight from the pif: brand + model, e.g. "Google Pixel 6a"
# (skip the manufacturer when the model already starts with it).
MD=$(grep -m1 '^MODEL=' "$PIF" 2>/dev/null | cut -d= -f2-)
MAN=$(grep -m1 '^MANUFACTURER=' "$PIF" 2>/dev/null | cut -d= -f2-)
case "$MD" in "$MAN "*|"$MAN"|'') ;; *) [ -n "$MAN" ] && MD="$MAN $MD" ;; esac
[ -z "$PATCH" ] && PATCH=$(grep -m1 '^SECURITY_PATCH=' "$PIF" 2>/dev/null | cut -d= -f2-)

row "📅" "${PATCH:-${T_unk:-unknown}}"
sleep 1

# --- Step 5: Device ---
# custom-pif already printed the device in Step 3, so don't repeat it here.
as_on custom_pif || row "📱" "${MD:-${T_unk:-unknown}}"
sleep 1
fi

# Fingerprint work finished: drop the self-write window so a later hand-edit of
# $CONFIG_DIR/pif.prop is seen as manual again.
command -v st_del >/dev/null 2>&1 && st_del pif_selfwrite

# --- Restart PI + status ---
# Recycle Play Store + the GMS DroidGuard via as_killpi (am, then killall as a
# second path for ROMs where the am binder call fails, see as_store.sh).
if command -v as_killpi >/dev/null 2>&1; then
    as_killpi
else
    am force-stop com.android.vending >/dev/null 2>&1
    am kill com.google.android.gms >/dev/null 2>&1
    killall -9 com.google.android.gms.unstable com.android.vending com.android.vending:background com.android.vending:quick_launch >/dev/null 2>&1
fi

# Status indicator: network again, and it runs right before "done": this is
# the call that froze the Action for good whenever asfetch hung.
if [ -x "$MODPATH/status_fetch.sh" ]; then
    MODPATH="$MODPATH" bounded 150 sh "$MODPATH/status_fetch.sh" manual >/dev/null 2>&1
fi

# --- WebUI: Magisk only (background, silent) ---
if [ -d /data/adb/magisk ] && [ "$KSU" != "true" ] && [ "$APATCH" != "true" ]; then
    PKG=io.github.a13e300.ksuwebui
    as_webui_notice 2>/dev/null
    [ -n "$(find "$MODPATH/.webui_busy" -mmin +5 2>/dev/null)" ] && rm -f "$MODPATH/.webui_busy" 2>/dev/null
    if ! pm path "$PKG" >/dev/null 2>&1 && [ ! -f "$MODPATH/.webui_busy" ]; then
        : > "$MODPATH/.webui_busy"
        {
            T=/data/local/tmp/.aswebui.apk
            API="https://api.github.com/repos/KOWX712/KsuWebUIStandalone/releases/latest"
            FB="https://github.com/KOWX712/KsuWebUIStandalone/releases/download/v1.0-59/KsuWebUI-v1.0-59-release.apk"
            # This download gets INSTALLED, so it is only taken over a connection
            # whose certificate was checked: asfetch (rustls, bundled Mozilla
            # roots) or curl. The generic dl_out / dl_to chain is not good enough
            # here: it falls back to busybox wget, which speaks TLS without
            # verifying the certificate at all, so anyone on the network path
            # could have answered with an APK of their own. No verified fetcher
            # (an x86 device without curl) means no automatic install.
            tls_out() {
                if [ -n "$ASFETCH" ]; then bounded 120 "$ASFETCH" -T 20 "$1" 2>/dev/null && return 0; fi
                if command -v curl >/dev/null 2>&1; then bounded 120 curl -fsSL --proto '=https' --proto-redir '=https' --connect-timeout 15 --speed-limit 1 --speed-time 20 --max-time 110 "$1" 2>/dev/null && return 0; fi
                return 1
            }
            tls_to() {
                rm -f "$1"
                if [ -n "$ASFETCH" ]; then bounded 600 "$ASFETCH" -T 60 -o "$1" "$2" 2>/dev/null && [ -s "$1" ] && return 0; fi
                if command -v curl >/dev/null 2>&1; then rm -f "$1"; bounded 600 curl -fsSL --proto '=https' --proto-redir '=https' --connect-timeout 15 --speed-limit 1 --speed-time 60 --max-time 590 -o "$1" "$2" 2>/dev/null && [ -s "$1" ] && return 0; fi
                rm -f "$1"
                return 1
            }
            # Only an asset of that one repository is accepted from the API answer.
            URL=$(tls_out "$API" 2>/dev/null | grep -o 'https://github\.com/KOWX712/KsuWebUIStandalone/releases/download/[^"]*\.apk' | head -1)
            [ -z "$URL" ] && URL="$FB"
            if tls_to "$T" "$URL" && [ -s "$T" ]; then
                chmod 644 "$T" 2>/dev/null
                pm install -r "$T" >/dev/null 2>&1
            fi
            rm -f "$T" "$MODPATH/.webui_busy" 2>/dev/null
        } &
    fi
fi

# --- One hint, then done ---
# A random one on every tap, never the same twice in a row. To add one, add a
# line: first half|second half (about 32 characters each).
HINTS="checker shows only DEVICE green?|reinstall it from the Play Store
only BASIC is green?|try bluejay, cubs or tangorpro
BASIC and DEVICE, no STRONG?|keybox banned, pick a new one
everything is red?|keybox revoked, pick a new one
no new keybox to pick?|nothing to do but wait for one
check without a checker app?|WebUI > Troubleshoot
don't use Shamiko, it's outdated|Zygisk Next can hide root itself
have or need another keybox?|WebUI > Custom keybox
an app still detects something?|WebUI > Target apps, tick it
one app needs its own keybox?|WebUI > Target apps
want another Pixel fingerprint?|WebUI > Advanced > Beta
want a note when STRONG drops?|WebUI > Status notification
checks too often, or too rarely?|WebUI > Check every
nothing works at all?|remove every other module, retry
something doesn't work?|WebUI > Troubleshoot
asking for help?|WebUI > Collect logs, send it"
[ -n "${T_hints:-}" ] && HINTS="$T_hints"
echo ""
if [ "$NO_ZYGISK" = 1 ]; then
    row "❗" "${T_zend:-no Zygisk yet, see the top}"
else
    # $RANDOM where the shell has it, the clock where it does not; the last one
    # shown is stepped over.
    _hc=$(echo "$HINTS" | wc -l)
    _hr=${RANDOM:-$(date +%s)}
    _hn=$((_hr % _hc + 1))
    [ "$_hn" = "$(st_get hint_last 2>/dev/null)" ] && _hn=$((_hn % _hc + 1))
    st_set hint_last "$_hn" >/dev/null 2>&1
    _h=$(echo "$HINTS" | sed -n "${_hn}p")
    row "💡" "${_h%%\|*}"
    row "👉" "${_h#*\|}"
    echo ""
fi

# --- Done ---
echo "  $LINE"
row "✅" "${T_done:-done}"
echo "  $LINE"
echo ""
row "📣" "@keyboxstrong"
row "📣" "@evokeroot"
row "👤" "@evokerr"
echo "  $LINE"
echo ""

if { [ "$KSU" = "true" ] || [ "$APATCH" = "true" ]; } \
   && [ "$KSU_NEXT" != "true" ] && [ "$WKSU" != "true" ] && [ "$MMRL" != "true" ]; then
    sleep 2
fi
