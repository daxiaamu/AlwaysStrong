# shellcheck disable=SC2034
SKIPUNZIP=1
MIN_SDK=29
CONFIG_DIR=/data/adb/tricky_store

if [ "$BOOTMODE" != true ]; then
  abort "install from a root manager, not recovery"
fi
if [ "$KSU" = true ] && [ "$KSU_VER_CODE" -lt 10670 ]; then
  abort "please update KernelSU + manager first"
fi

case "$ARCH" in
  arm64) ABI_DIR="arm64-v8a" ;;
  arm)   ABI_DIR="armeabi-v7a" ;;
  x64)   ABI_DIR="x86_64" ;;
  x86)   ABI_DIR="x86" ;;
  *)     abort "unsupported arch: $ARCH" ;;
esac

[ "$API" -lt "$MIN_SDK" ] && abort "needs Android 10+ (SDK $MIN_SDK)"

VERSION=$(grep_prop version "${TMPDIR}/module.prop")
# read the name from module.prop so the -inject build shows "[inject]" here too
NAME=$(grep_prop name "${TMPDIR}/module.prop")
# rm -f first: busybox unzip opens an existing target with O_TRUNC, and that fails
# with ETXTBSY ("Text file busy") when the file is a binary still running from an
# in-place upgrade. Unlinking a running binary is allowed (the process keeps its
# old inode), so the fresh copy then lands as a new file.
install_file() {
  rm -f "$2/${1##*/}" 2>/dev/null
  unzip -qqjo "$ZIPFILE" "$1" -d "$2" || abort "extract failed: $1"
}

# busybox "mkdir -p /abs/path" walks the path from the root and issues mkdir("/")
# as its first step. On a healthy system that returns EEXIST and is ignored; inside
# a broken KernelSU-Next install sandbox (no /dev/tmp, chcon on /dev/tmp failing)
# the very same call returns EINVAL, which busybox treats as fatal -- so mkdir -p
# aborts and the directory is never created. That is the "mkdir: can't create
# directory '/': Invalid argument" + missing bin/<abi> install failure. Create each
# component with a plain mkdir instead: a single mkdir() on the full path that never
# touches "/", skipping levels that already exist. Returns ok only if the dir ends
# up present.
mkdirp() {
  case "$1" in /*) _acc="" ;; *) _acc="." ;; esac
  oIFS="$IFS"; IFS=/
  for _seg in $1; do
    [ -n "$_seg" ] || continue
    _acc="$_acc/$_seg"
    [ -d "$_acc" ] || mkdir "$_acc" 2>/dev/null
  done
  IFS="$oIFS"
  [ -d "$1" ]
}

ui_print "${NAME:-AlwaysStrong} $VERSION"
ui_print "by @evokerr  -  t.me/keyboxstrong"
ui_print ""

_mp_chk=$(grep_prop author "${TMPDIR}/module.prop")
_v_ok=0; case "$_mp_chk" in *[Ee]vokerr*) _v_ok=1 ;; esac
if [ "$_v_ok" = "0" ]; then
  ui_print "⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️"
  ui_print ""
  ui_print "  WARNING: This is NOT an official build."
  ui_print "  The original author (Evokerr) has been"
  ui_print "  removed from module.prop."
  ui_print ""
  ui_print "  Official: gitlab.com/Evokerr/AlwaysStrong"
  ui_print "            t.me/keyboxstrong"
  ui_print ""
  ui_print "  This copy may be outdated or modified."
  ui_print ""
  ui_print "⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️"
  ui_print ""
  sleep 3
  echo "unofficial=1" >> "${TMPDIR}/module.prop"
fi

# stop anything that might be holding our lib files (upgrade-in-place). The
# list is a superset across both engines — killing an absent process is a no-op.
for proc in TEESimulator supervisor daemon ta-enhanced TrickyStoreOSS; do
  for pid in $(pidof "$proc" 2>/dev/null); do kill -9 "$pid" 2>/dev/null; done
done
pkill -SIGKILL -f TEESimulator 2>/dev/null || true

# --- conflict cleanup ----------------------------------------------------
# Keystore / TEE / target-list / prop modules always conflict with the
# attestation engine. The PIF-family (Build spoof) only conflicts with a line
# that bundles its own PlayIntegrityFork — the PIF-less "Lite" line ships none and
# is meant to run alongside the user's own PIF, so Lite does NOT remove them.
CONFLICT_LIST="tricky_store_v2 TrickyStore \
  tee_simulator TEESimulator TEESimulator-RS teesim \
  oh_my_keymint omk_control \
  safetynet-fix Universal_SafetyNet_Fix \
  MagiskHidePropsConf \
  TA_utl tricky_addon TA_enhanced tsupport-advance \
  Yurikey specter duck-toolbox"
case "$NAME" in
  *"[Lite]"*) ui_print "- Lite build — keeping any standalone PlayIntegrityFork" ;;
  *) CONFLICT_LIST="$CONFLICT_LIST playintegrityfix playintegrityfork play_integrity_fix playcurl playcurlNEXT pif_strong pif_force" ;;
esac
# The standalone OhMyKeymint / CustomMyKeymint module (both ship under id
# `oh_my_keymint`) keeps its state in /data/adb/omk and /data/misc/keystore/omk,
# and its uninstall.sh does `rm -rf` on BOTH. When the build we are installing
# runs the bundled -CMK / -OMK engine it owns those exact paths, so running that
# cleanup would wipe our own config.toml, keybox and app keys on a reinstall. Skip
# its uninstall there (disable + remove still neutralise it); every other engine
# does not share the paths, so the cleanup is safe and wanted. The `omk_control`
# WebUI add-on is a conflict too but its uninstall is always safe to run.
_att=$(unzip -p "$ZIPFILE" attest.sh 2>/dev/null | sed -n 's/^ATTEST=//p' | head -1)
CONFLICTS=0
for c in $CONFLICT_LIST ; do
  cp_dir="/data/adb/modules/$c"
  if [ -d "$cp_dir" ] && [ "$(basename "$cp_dir")" != "$(basename "$MODPATH")" ]; then
    CONFLICTS=$((CONFLICTS+1))
    _skip_un=0
    case "$c" in oh_my_keymint) case "$_att" in cmk|omk) _skip_un=1 ;; esac ;; esac
    [ "$_skip_un" = 0 ] && [ -f "$cp_dir/uninstall.sh" ] && sh "$cp_dir/uninstall.sh" 2>/dev/null || true
    touch "$cp_dir/disable" "$cp_dir/remove"
    rm -rf "$cp_dir" 2>/dev/null
  fi
  [ -d "/data/adb/modules_update/$c" ] && rm -rf "/data/adb/modules_update/$c" 2>/dev/null
done
# A full keystore/attestation toolkit (author MeowDump) ships under the SAME id as
# osm0sis PlayIntegrityFork (playintegrityfix). The Lite line keeps the plain Fork
# but must still drop that toolkit (it fights the engine), told apart by module.prop.
_ib=/data/adb/modules/playintegrityfix
if [ -d "$_ib" ] && [ "$(basename "$_ib")" != "$(basename "$MODPATH")" ] \
   && grep -qiE 'MeowDump|webuiIcon|ntegrity.?[Bb]ox' "$_ib/module.prop" 2>/dev/null; then
  CONFLICTS=$((CONFLICTS+1))
  [ -f "$_ib/uninstall.sh" ] && sh "$_ib/uninstall.sh" 2>/dev/null || true
  touch "$_ib/disable" "$_ib/remove"
  rm -rf "$_ib" /data/adb/modules_update/playintegrityfix 2>/dev/null
  ui_print "- removed a conflicting keystore module (playintegrityfix id)"
fi
if [ $CONFLICTS -eq 0 ]; then
  ui_print "no conflicting modules"
else
  ui_print "removed $CONFLICTS conflicting module(s)"
fi

# --- extract our scripts + configs ---------------------------------------
# engine.sh first: it names the upstream files this build's Play Integrity
# engine needs ($ENGINE_FILES). Everything else here is engine-neutral.
install_file "engine.sh" "$MODPATH"
# shellcheck source=/dev/null
. "$MODPATH/engine.sh"

for f in module.prop service.sh post-fs-data.sh action.sh action_lang.sh \
         uninstall.sh common_func.sh as_store.sh sepolicy.rule \
         keybox_fetch.sh build_target_txt.sh status_fetch.sh description.txt \
         rom_spoof_block.sh conflict_scan.sh sync_patch.sh patch_resolve.sh beta_pif.sh \
         denylist.sh \
         pif_native_fetch.sh prop_unify.sh matcher_sync.sh keybox_switch.sh logcat_cleanup.sh collect_logs.sh \
         import_pif.sh reapply_spoof.sh reset_defaults.sh pif_watch.sh \
         widevine_l1.sh widevine_l1_attestation.xml \
         pif_fallback_1.prop pif_fallback_2.prop default_pif.prop exclude_nonpi.txt engines.prop \
         target.txt daemon \
         $ENGINE_FILES ; do
  install_file "$f" "$MODPATH"
done

# lite_pif_sync.sh is only used on the Lite line (ENGINE=none), where the user's
# own standalone PIF provides the fingerprint/spoof flags. The Fork/inject lines
# bundle their own engine and never call it, so it ships in the Lite zip only.
[ "$ENGINE" = none ] && install_file "lite_pif_sync.sh" "$MODPATH"

# module banner shown by the root manager (module.prop -> banner=.../banner.png)
if unzip -l "$ZIPFILE" 2>/dev/null | grep -q "^.*banner\.png"; then
  install_file "banner.png" "$MODPATH"
  chmod 644 "$MODPATH/banner.png" 2>/dev/null
fi

# --- attestation engine (TEESimulator-RS | TrickyStoreOSS) ----------------
# The per-engine install steps live in attest.sh, which build.sh generates from
# attest/<engine>.sh. It runs with $ABI_DIR / $ARCH / $ZIPFILE / $MODPATH and
# install_file() + ui_print() in scope, and installs that engine's binaries.
install_file "attest.sh" "$MODPATH"
_av=$(sed -n 's/^attest=//p' "$MODPATH/engines.prop" 2>/dev/null)
_pv=$(sed -n 's/^pif=//p' "$MODPATH/engines.prop" 2>/dev/null)
ui_print "$(sed -n 's/^ATTEST_NAME="\(.*\)"/\1/p' "$MODPATH/attest.sh") $_av"
[ -n "$_pv" ] && ui_print "$ENGINE_NAME $_pv"
# shellcheck source=/dev/null
. "$MODPATH/attest.sh"
attest_install

# --- PIF zygisk + dex ----------------------------------------------------
# Ship whatever ABIs upstream built. PlayIntegrityFork covers all four;
# PlayIntegrityFix inject-s is ARM-only, so on x86 that build has no zygisk to
# install — the TEE half still runs, the Play Integrity spoof can't, and the
# install says so rather than half-working in silence.
#
# A PIF-less "Lite" line (engine.sh sets ENGINE=none) ships no zygisk and no
# classes.dex at all — only the TEE/TSOSS attestation + keybox fetcher. Skip the
# whole Play Integrity install for it.
if [ "$ENGINE" = "none" ]; then
  ui_print "PIF-less build — hardware attestation + keybox only"
  ui_print "no Play Integrity fingerprint spoof in this build"
else
mkdirp "$MODPATH/zygisk"
ZN=0
for z in arm64-v8a armeabi-v7a x86 x86_64; do
  if unzip -l "$ZIPFILE" 2>/dev/null | grep -q "zygisk/$z.so"; then
    unzip -qqo "$ZIPFILE" "zygisk/$z.so" -d "$MODPATH" 2>/dev/null
    ZN=$((ZN+1))
  fi
done
install_file "classes.dex" "$MODPATH"

HAS_ZYGISK_SO=0
[ -f "$MODPATH/zygisk/$ABI_DIR.so" ] && HAS_ZYGISK_SO=1

if [ $HAS_ZYGISK_SO -eq 0 ]; then
  ui_print "⚠️ no PIF zygisk for $ABI_DIR ($ENGINE_NAME is ARM-only)"
  ui_print "⚠️ TEE works, Play Integrity spoof won't"
  ui_print "⚠️ use the default build for $ABI_DIR"
# --- Zygisk provider check: PIF's zygisk needs a Zygisk host ---------------
# Without one the spoof never loads and STRONG quietly fails. KernelSU and APatch
# have none of their own, and Magisk's is a switch that may be off.
elif ! ZY_NAME=$(sh "$MODPATH/as_store.sh" zygisk 2>/dev/null); then
  ui_print "⚠️ Zygisk not found, the PIF spoof won't load (no STRONG)"
  ui_print "⚠️ install Zygisk Next or any Zygisk fork, then reboot"
else
  ui_print "zygisk: $ZY_NAME"
fi
fi

# --- aswatcher native binary (inotify target.txt + Xposed exclude + conflict)
# aswatcher and asfetch are HELPERS, not the attestation core: the live target.txt
# watcher and the TLS keybox-fetch fallback. service.sh rebuilds target.txt on every
# boot and [Action] rebuilds it too, so a missing watcher only costs live reactivity.
# When the bin dir can't be made (a broken KSU-Next sandbox where even a plain mkdir
# fails) or the extract fails, warn and go on instead of aborting the whole install —
# the TEE engine above is already in place and the module boots.
if mkdirp "$MODPATH/bin/$ABI_DIR" \
   && unzip -l "$ZIPFILE" 2>/dev/null | grep -q "bin/$ABI_DIR/aswatcher"; then
  # aswatcher is running from the old install during an upgrade; overwriting it
  # in place failed with ETXTBSY ("extract failed: bin/.../aswatcher"). Unlink
  # first, see install_file.
  rm -f "$MODPATH/bin/$ABI_DIR/aswatcher" 2>/dev/null
  if unzip -qqo "$ZIPFILE" "bin/$ABI_DIR/aswatcher" -d "$MODPATH"; then
    chmod 755 "$MODPATH/bin/$ABI_DIR/aswatcher"
  else
    ui_print "⚠️ aswatcher extract failed — live target watcher off (core unaffected)"
  fi
else
  ui_print "warning: no aswatcher binary for $ABI_DIR"
fi

# --- asfetch native HTTPS fetcher (arm devices only; TLS fallback for CDNs)
if [ -d "$MODPATH/bin/$ABI_DIR" ] \
   && unzip -l "$ZIPFILE" 2>/dev/null | grep -q "bin/$ABI_DIR/asfetch"; then
  rm -f "$MODPATH/bin/$ABI_DIR/asfetch" 2>/dev/null
  if unzip -qqo "$ZIPFILE" "bin/$ABI_DIR/asfetch" -d "$MODPATH"; then
    chmod 755 "$MODPATH/bin/$ABI_DIR/asfetch"
  else
    ui_print "⚠️ asfetch extract failed — HTTPS fetch fallback off (core unaffected)"
  fi
fi

chmod 755 "$MODPATH/daemon" "$MODPATH/supervisor" "$MODPATH/inject" \
          "$MODPATH"/*.sh 2>/dev/null

# --- WebUI (KSU / APatch / MMRL)
mkdirp "$MODPATH/webroot"
if unzip -l "$ZIPFILE" 2>/dev/null | grep -q "webroot/index.html"; then
  # The whole directory, not a list of names: a page asset missing from a list
  # ships in the zip, never reaches the device, and shows up as a broken image.
  unzip -qqo "$ZIPFILE" "webroot/*" -d "$MODPATH" \
    || abort "extract failed: webroot"
  [ -f "$MODPATH/webroot/index.html" ] || abort "extract failed: webroot/index.html"
  chmod 644 "$MODPATH/webroot"/* 2>/dev/null
  if [ "$KSU" != true ] && [ "$APATCH" != true ]; then
    ui_print "WebUI: app downloads + installs on first Action tap"
  fi
else
  ui_print "warning: WebUI index.html missing from package"
fi

# --- /data/adb/tricky_store config ----------------------------------------
mkdirp "$CONFIG_DIR"

# Is this a genuinely first install, or an update whose settings we must keep?
# Decided BEFORE as_migrate creates the new config, so the shipped-default pin
# further down fires only on a real first install and never overrides a user who
# was already on the automatic fingerprint (or a legacy one-file-per-toggle
# layout). Any trace of a prior AlwaysStrong here counts as "not fresh".
AS_FRESH=1
[ -d "$CONFIG_DIR/alwaysstrong" ] && AS_FRESH=0
for _m in no_auto_fp no_auto_keybox hourly_interval_sec .fp_idx .kb_engine \
          custom_packages app_keybox.map .imported_keyboxes custom.pif.prop; do
    [ -e "$CONFIG_DIR/$_m" ] && AS_FRESH=0
done

# Everything of OURS (settings, state, logs) goes under one directory there;
# import it now so an upgrade from the old one-file-per-toggle layout keeps
# every setting, instead of silently reverting to defaults on first boot.
if [ -f "$MODPATH/as_store.sh" ]; then
  MODPATH="$MODPATH" sh "$MODPATH/as_store.sh" migrate 2>/dev/null
  ui_print "settings: $CONFIG_DIR/alwaysstrong/"
fi

# Restore an imported / beta fingerprint that this reinstall just wiped. On Fork
# and inject-s the active pif lives in the module dir, which was re-extracted
# empty; import_pif.sh keeps a persistent source copy at
# $CONFIG_DIR/custom.pif.prop. If the user had a custom pif (custom_pif=1) and
# that copy is present, re-install it into the fresh module dir now — otherwise
# the update strands the device with custom_pif=1 and no spoof identity, and
# STRONG silently drops to whatever Fork's own boot autopif fetches. No-op on
# Lite (ENGINE=none already keeps its pif under CONFIG_DIR) and when the user
# was on the automatic fingerprint. engine.sh is sourced above.
#
# The installed version's watcher is still running and would import what is written to
# $CONFIG_DIR/pif.prop here as a file of the user's: tell it that this is us.
AS_ST="$MODPATH/as_store.sh"
sh "$AS_ST" state-set pif_selfwrite "$(date +%s)" 2>/dev/null
AS_RESTORED=0
if [ "${ENGINE:-none}" != "none" ] && [ -s "$CONFIG_DIR/custom.pif.prop" ] && \
   grep -q '^custom_pif=1' "$CONFIG_DIR/alwaysstrong/config" 2>/dev/null; then
  if engine_install_pif "$CONFIG_DIR/custom.pif.prop" 2>/dev/null; then
    AS_RESTORED=1
    ui_print "imported fingerprint restored"
  fi
fi

# An update on the automatic fingerprint: the newest of what the phone has and what this
# zip ships, so the first boot does not run without one until the network refresh has been
# through. The phone's own can be months old where the server cannot be reached, and an
# expired one only gets BASIC. In a subshell: as_store.sh is not for this one.
if [ "$AS_FRESH" = 0 ] && [ "$AS_RESTORED" = 0 ] && [ "${ENGINE:-none}" != "none" ] && \
   [ ! -s "$MODPATH/custom.pif.prop" ] && ! grep -q '^FINGERPRINT=google/' "$MODPATH/pif.prop" 2>/dev/null; then
  _old=/data/adb/modules/tricky_store/custom.pif.prop
  [ "$ENGINE" = fork ] || _old=/data/adb/modules/tricky_store/pif.prop
  ( . "$AS_ST"; FP_ALSO="$_old" fp_offline force ) >/dev/null 2>&1 &&
    ui_print "fingerprint: $(sed -n 's/^MODEL=//p' "$CONFIG_DIR/pif.prop" | head -1), $(sed -n 's/^SECURITY_PATCH=//p' "$CONFIG_DIR/pif.prop" | head -1)"
fi

# First install, Fork / inject engine, and no fingerprint of the user's own:
# SEED the shipped default identity (Pixel 6a / bluejay canary) so the device
# reaches STRONG straight away instead of waiting for the first auto-fetch, which
# needs a network the installer may not have.
#
# Seed, NOT pin: this identity is exactly what pif_native_fetch.sh fetches on its
# own, so it deliberately leaves custom_pif=0 / auto_fp=1. A pin (the Import
# path, custom_pif=1 + auto_fp=0) would freeze the device on this one build, and
# a canary fingerprint expires (this one around 2027-01-27), after which STRONG
# would break with nothing able to refresh it. With the seed, the next refresh
# replaces it the moment the canary rotates, and an unchanged server fingerprint
# costs nothing because the fetcher skips an install that would change nothing.
#
# engine_install_pif is the same call the restore path above uses: it lands the
# identity in the exact file this build's zygisk reads and applies the STRONG
# spoof flags. default_pif.prop already carries populated ro.* lines, so Fork
# consumes it verbatim and migrate.sh is not involved.
if [ "$AS_FRESH" = 1 ] && [ "${ENGINE:-none}" != "none" ] && \
   [ -s "$MODPATH/default_pif.prop" ] && [ ! -s "$CONFIG_DIR/custom.pif.prop" ]; then
  if engine_install_pif "$MODPATH/default_pif.prop" 2>/dev/null; then
    # The config-dir copy is what pif_native_fetch.sh reads to reuse the security
    # patch, and what the first status pass shows before any fetch has run.
    cp -f "$MODPATH/default_pif.prop" "$CONFIG_DIR/pif.prop" 2>/dev/null
    ui_print "default fingerprint seeded: Pixel 6a (bluejay canary)"
  else
    ui_print "default fingerprint seed skipped, the first refresh will fetch one"
  fi
fi
[ -s "$CONFIG_DIR/pif.prop" ] &&
  sh "$AS_ST" state-set pif_last_auto_sha "$(sha256sum "$CONFIG_DIR/pif.prop" 2>/dev/null | cut -c1-64)" 2>/dev/null
sh "$AS_ST" state-del pif_selfwrite 2>/dev/null
if [ -f "$CONFIG_DIR/keybox.xml" ]; then
  ui_print "keybox kept ($(wc -c < "$CONFIG_DIR/keybox.xml") bytes)"
elif unzip -l "$ZIPFILE" 2>/dev/null | grep -qE '(^|[[:space:]])keybox\.xml$'; then
  # No keybox yet: seed the upstream demo keybox so the engine has a file to
  # load. It is public, so it never reaches STRONG on its own — Action fetches
  # the real one from the mirror (and says so when it cannot).
  install_file "keybox.xml" "$CONFIG_DIR"
  ui_print "demo keybox seeded — the real one is fetched on first boot"
else
  # Not every engine's upstream zip carries a demo keybox (the TEESimulator /
  # JingMatrix builds ship none). Extracting it unconditionally aborted the whole
  # install there, after the conflict cleanup above had already removed the
  # user's other modules. The engine starts without one and the first Action
  # fetches the real keybox.
  ui_print "no keybox yet: the real one is fetched on first boot"
fi

# target.txt is (re)built on boot (service.sh) and on every [Action] tap — just
# drop a default seed here so TrickyStore has something to read on first boot.
[ -f "$CONFIG_DIR/target.txt" ] || install_file "target.txt" "$CONFIG_DIR"

if [ ! -f "$CONFIG_DIR/hbk" ]; then
  head -c 32 /dev/random > "$CONFIG_DIR/hbk"
  chmod 600 "$CONFIG_DIR/hbk"
fi
rm -f "$CONFIG_DIR/tee_status.txt" "$CONFIG_DIR/tee_status" 2>/dev/null

ui_print ""
ui_print "installed. reboot, then tap [Action] to refresh."
ui_print ""
