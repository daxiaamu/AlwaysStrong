#!/system/bin/sh
# Attestation-engine adapter: OhMyKeymint / OMK (qwq233, --engine omk).
#
# The ORIGINAL that attest/cmk.sh's CustomMyKeymint forks: a full Rust KeyMint
# implementation (the `keymint` binary) plus a one-shot `inject` that loads OMK's
# routing payload into keystore2. Two tiny sh daemons supervise the pair. Unlike
# TEESimulator-RS and TrickyStoreOSS it does NOT read /data/adb/tricky_store/,
# it has its own /data/misc/keystore/omk/{config.toml,injector.toml,keybox.xml}.
# This adapter bridges the two, the way attest/teesim.sh does for JingMatrix:
# it keeps OMK's keybox a copy of the AlwaysStrong-managed one (so the auto
# keybox fetch feeds it), writes the active pif's identity + security patch into
# [device]/[trust], forces a green root of trust, and regenerates injector.toml's
# `scoop` from /data/adb/tricky_store/target.txt.
#
# THIS FILE IS attest/cmk.sh ADAPTED, NOT A COPY. The fork kept every path and
# the whole config.toml schema, so the keybox copy, the [trust]/[device] bridge
# and the vb_key pinning below are deliberately identical. What differs, and why
# a shared adapter with a flag would not be simpler:
#
#   1. injector.toml schema. Both parsers are serde deny_unknown_fields, and the
#      fork ADDED [main].attestation_generation_delay_ms,
#      [main].operation_start_delay_ms and [filter].system_app_contexts. Writing
#      any of them here makes OhMyKeymint reject the whole file, which leaves its
#      request routing disabled. The template below omits them, and
#      omk_strip_fork_keys() removes them from a file a -CMK build left behind.
#   2. `scoop` grammar. The fork accepts package, package@user_id and
#      uid:<full android uid>; upstream accepts EXACT PACKAGE NAMES ONLY (its
#      Configuration Guide: no labels, no partial names, no wildcards). So the
#      uid: pinning cmk.sh relies on is simply absent here, and a shared-UID
#      caller is covered by listing any one package of the group instead.
#   3. config.toml [main]. Same version 3 and the same [crypto]/[trust]/[device]
#      tables, but the fork added ta_operation_delay_ms, ta_generation_delay_ms,
#      ta_control_delay_ms and mask_strongbox_feature. A config.toml the fork
#      wrote therefore stops THIS keymint from starting at all, so the same strip
#      runs on it.
#   4. Daemon supervision. The fork's daemons self-lock (a mkdir lock plus their
#      own pid file); upstream's do neither, and its service.sh is what records
#      the pid. omk_start_daemon() therefore writes the pid file itself.
#   5. Android 13 (API 33) minimum, against the fork's Android 12.
#
# 64-bit only; upstream builds arm64-v8a only (its customize.sh knows x86_64, but
# no such binary is published). build.sh stages the payload under $MODPATH/omk/,
# keeping UPSTREAM'S OWN layout so its daemon scripts work verbatim (they resolve
# $MODDIR/libs/<abi>/keymint):
#   omk/daemon, omk/daemon-injector, omk/libs/<abi>/{keymint,inject}
# and its demo keybox as the zip-root keybox.xml (what customize.sh seeds into
# /data/adb/tricky_store when the user has none yet).
#
# We deliberately do NOT ship upstream's service.sh / post-fs-data.sh: ours own
# the boot stages, and its post-fs-data.sh would also wipe the daemon pid files
# on a KernelSU userspace restart while the daemons are still running, which
# (with no self-lock) double-starts both of them. The keybox / injector.toml
# seeding it does is covered by attest_install + omk_gen_config here, and the
# directory modes by both.
#
# build.sh copies this file in as attest.sh. customize.sh sources it for
# attest_install (with $API / $ABI_DIR / $ARCH / $ZIPFILE / $MODPATH +
# install_file() / ui_print() in scope); service.sh sources it for
# attest_early / attest_start /
# attest_alive / omk_gen_config (with $MODDIR in scope); keybox_fetch.sh and
# build_target_txt.sh source it for attest_notify (with $MODPATH in scope).

ATTEST=omk
ATTEST_NAME="OhMyKeymint (OMK)"
# Both paths are upstream's own: /data/misc/keystore/omk is compiled into the
# keymint binary and /data/adb/omk into its daemon scripts, so neither is ours to
# rename. Same for the restart.* trigger names and the keymint/inject hot-update
# names below. The fork reuses all of them, which is exactly why only one of the
# two engines can be installed at a time.
OMK_DATA=/data/misc/keystore/omk      # config.toml / injector.toml / keybox.xml
OMK_STATE=/data/adb/omk               # daemon pids, restart.* triggers

# The injector hijacks keystore2, so it has to be running at the service stage:
# a late start leaves the first attestation requests on the real HAL. Upstream
# starts both daemons from its own service.sh for the same reason.
# service.sh honours attest_early.
attest_early() { return 0; }

# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------

# Lowercase, strip the separators a hex digest is usually pasted with.
omk_clean() { printf '%s' "$1" | tr 'A-F' 'a-f' | tr -d ' \t\r\n:'; }

# True for 64 lowercase hex chars that are not all zero. An all-zero digest is
# exactly what an unlocked bootloader reports, and it is the thing we are here
# to replace, so it must not pass as a usable value.
omk_hex64() {
    case "$1" in ''|*[!0-9a-f]*) return 1 ;; esac
    [ "${#1}" -eq 64 ] || return 1
    case "$1" in *[!0]*) return 0 ;; *) return 1 ;; esac
}

# TOML string value: quote it, after removing the characters that would either
# break the quoting or collide with the spec separators used below. Identity
# strings come from a pif.prop, so this only ever trims pathological input.
omk_str() { printf '"%s"' "$(printf '%s' "$1" | tr -d '"\\;|\t\r\n')"; }

# Atomically publish $1.tmp as $1 with keystore ownership. OMK's watchers take
# an inotify watch on the PARENT DIRECTORY and filter by file name, so a rename
# into place arrives as IN_MOVED_TO -> its "replace-save" trigger, the one path
# whose reader retries a torn read. A plain truncate-and-write would instead be
# a bare close-write with no retry, and a config.toml caught half-written stops
# keymint from starting at all. Mode/owner go on the temp BEFORE the rename so
# the file is never briefly unreadable by keystore.
omk_publish() {
    chmod "${2:-0600}" "$1.tmp" 2>/dev/null
    chown 1017:1017 "$1.tmp" 2>/dev/null
    mv -f "$1.tmp" "$1" 2>/dev/null
}

# Delete `<key> = ...` lines from $1 for every key named in $2.. (space
# separated), in place, keeping the rest byte-identical. Prints nothing; returns
# 0 only when it actually removed something, so the caller can decide whether a
# restart is owed.
#
# WHY this exists: /data/misc/keystore/omk/ is shared with the CustomMyKeymint
# fork (-CMK builds), which writes keys upstream's parser does not know. Both
# parsers are serde deny_unknown_fields, so a leftover fork key is not ignored:
# a config.toml carrying one stops keymint from STARTING, and an injector.toml
# carrying one leaves request routing disabled. Flashing -OMK over -CMK is an
# obvious thing for a nightly user to try, and without this it looks like the
# engine is simply broken. Stripping only the known fork-only keys keeps the
# generated [crypto] secrets (and therefore every existing key) intact, which
# regenerating the file would not.
#
# A value may span lines: keymint writes its arrays one element per line, so the
# key goes together with everything up to the closing bracket. Dropping only the
# first line leaves the elements behind and breaks the file it was meant to fix.
# A hand-written [app_patch_levels."pkg@user"] subtable, which is fork-only too,
# is NOT handled here and still needs removing by hand.
# Distinct variable names (_sf/_sk/_sre) because sh has no locals and
# omk_gen_config reuses _f for its own pif search further down.
omk_strip_fork_keys() {
    _sf="$1"; shift
    [ -s "$_sf" ] || return 1
    _sre=""
    for _sk in "$@"; do _sre="${_sre:+$_sre|}$_sk"; done
    # [[:blank:]], not [ \t]: in a grep bracket expression "\t" is a backslash and
    # a t, and a tab-indented key would survive.
    grep -qE "^[[:blank:]]*($_sre)[[:blank:]]*=" "$_sf" || return 1
    # Never leave a half-written .tmp behind: the caller only publishes on a 0
    # return, and a stale .tmp would otherwise be published by the NEXT pass.
    if ! awk -v re="^[ \t]*($_sre)[ \t]*=" '
        # The bracket goes FIRST in its class: busybox awk, which runs this during
        # an install, does not take a backslash in there as an escape.
        function depth(l) {          # open minus closed brackets, strings aside
            gsub(/"[^"]*"/, "", l); sub(/#.*/, "", l)
            return gsub(/[[{]/, "", l) - gsub(/[]}]/, "", l)
        }
        open > 0 { open += depth($0); next }
        $0 ~ re  { l = $0; sub(/^[^=]*=/, "", l); open = depth(l); next }
        { print }
        END { exit (open > 0) }      # never closed: touch nothing
        ' "$_sf" > "$_sf.tmp" 2>/dev/null \
       || [ ! -s "$_sf.tmp" ]; then
        rm -f "$_sf.tmp" 2>/dev/null
        return 1
    fi
    return 0        # caller publishes $_sf.tmp with the right mode
}

# ---------------------------------------------------------------------------
# The config bridge
# ---------------------------------------------------------------------------
# Rewrites OMK's two active files from AlwaysStrong's state:
#   keybox.xml     <- /data/adb/tricky_store/keybox.xml  (copy, see below)
#   injector.toml  <- target.txt, as `scoop`
#   config.toml    <- the active pif's identity + security patch + root of trust
# Called at install, at boot (attest_start), hourly (service.sh) and through
# attest_notify whenever keybox.xml or target.txt is rewritten.
#
# config.toml is edited KEY BY KEY, never rewritten. OMK generates [crypto] per
# device (four 32-byte seeds that KeyBlob encryption is derived from) and the
# field is mandatory: a config.toml without it does not deserialize, and a
# malformed config.toml present at startup stops keymint entirely. Regenerating
# it would also silently destroy every key protected by the old secrets. So we
# only ever edit the keys we own and leave the rest of the file byte-identical.
omk_reqid() {
    # omk_reqid <brand|device|name|model|manufacturer> <the fingerprint's value>
    # Which identity Android puts in an attestation request is decided in the
    # framework (AndroidKeyStoreKeyPairGeneratorSpi, Build.X_FOR_ATTESTATION):
    #   Android 14+     ro.product.X_for_attestation, else ro.product.vendor.X
    #   Android 12, 13  Build.X, which PIF spoofs inside Play services
    # PIF leaves the first two alone, so on 14+ the request names the phone itself.
    _rq=""
    if [ "$(getprop ro.build.version.sdk 2>/dev/null)" -ge 34 ] 2>/dev/null; then
        # The matcher can change the manufacturer at any time, but Play services
        # keeps naming the one zygote read at boot (recorded by post-fs-data.sh).
        [ "$1" = manufacturer ] && command -v st_get >/dev/null 2>&1 && _rq=$(st_get rkp_boot_att)
        [ -n "$_rq" ] || _rq=$(getprop "ro.product.$1_for_attestation" 2>/dev/null)
        case "$_rq" in ''|unknown) _rq=$(getprop "ro.product.vendor.$1" 2>/dev/null) ;; esac
        [ "$_rq" = unknown ] && _rq=""
    fi
    printf '%s' "${_rq:-$2}"
}

# The vb_key the engine's existing KeyBlobs are encrypted with, when it is not the
# one we would pin. On a first run config.toml says "auto": keymint resolves a key
# itself, records it in data/vbmeta_state.toml and creates its boot-level key under
# it. Pinning any other value after that leaves the blob undecryptable, and keymint
# then exits at every start ("failed to initialize boot-level key cache").
# Prints the recorded key in the two cases where it is the right one:
#   * config.toml is still on "auto", so the recorded key is the one in use
#   * the last start died on exactly that error, so a wrong key is pinned already
# Prints nothing otherwise: a pinned key that works must stay.
omk_engine_vbk() {
    _ek=$(sed -n 's/^[[:blank:]]*vb_key[[:blank:]]*=[[:blank:]]*"\([^"]*\)".*/\1/p' "$OMK_DATA/data/vbmeta_state.toml" 2>/dev/null | head -1)
    _ek=$(omk_clean "$_ek"); omk_hex64 "$_ek" || return 0
    if ! grep -q '^[[:blank:]]*vb_key[[:blank:]]*=[[:blank:]]*"auto"' "$OMK_DATA/config.toml" 2>/dev/null; then
        # keymint.log is rotated at each start, so the crash may sit in the .1 file
        # while the next attempt has only just begun writing the new one.
        _el="$OMK_DATA/logs/keymint.log"
        tail -n 1 "$_el" 2>/dev/null | grep -q 'failed to initialize boot-level key cache' ||
        tail -n 1 "$_el.1" 2>/dev/null | grep -q 'failed to initialize boot-level key cache' || return 0
    fi
    printf '%s' "$_ek"
}

omk_gen_config() {
    _md="${MODDIR:-$MODPATH}"
    _tgt=/data/adb/tricky_store/target.txt
    _cfg="$OMK_DATA/config.toml"
    _inj="$OMK_DATA/injector.toml"
    _kb="$OMK_DATA/keybox.xml"
    mkdir -p "$OMK_DATA" "$OMK_STATE" 2>/dev/null
    chmod 0770 "$OMK_DATA" 2>/dev/null
    chown 1017:1017 "$OMK_DATA" 2>/dev/null

    # --- repair a config the CustomMyKeymint fork left behind -------------
    # Runs FIRST and on every pass: a config.toml with a fork-only [main] key
    # stops keymint from starting, so nothing downstream here would ever see a
    # config.toml to edit. The four keys are the fork's [main] additions; the
    # published file keeps 0660 (what keymint itself writes it with) and the
    # restart trigger is touched because [main] is not hot-reloadable anyway.
    if omk_strip_fork_keys "$_cfg" ta_operation_delay_ms ta_generation_delay_ms \
                                  ta_control_delay_ms mask_strongbox_feature; then
        omk_publish "$_cfg" 0660
        : > "$OMK_STATE/restart.keymint" 2>/dev/null
    fi
    # Same for the injector's two [main] delays and its [filter] context map. An
    # inline table spans one line here, so dropping the line drops the whole key.
    if omk_strip_fork_keys "$_inj" attestation_generation_delay_ms \
                                   operation_start_delay_ms system_app_contexts; then
        omk_publish "$_inj" 0600
    fi

    # --- keybox: a COPY, never a symlink ---------------------------------
    # AlwaysStrong manages one keybox at /data/adb/tricky_store/keybox.xml and
    # refreshes it; OMK reads its own path. A symlink cannot bridge the two:
    #   * its watcher watches the PARENT DIRECTORY (inotify_add_watch on
    #     /data/misc/keystore/omk, events filtered by name), and inotify never
    #     reports a write to a symlink's target in another directory, the same
    #     trap attest/teesim.sh documents, except teesim can be nudged by
    #     rewriting its config, and OMK's keybox reload has no such side door;
    #   * keymint REPLACES this path itself (atomically, preserving metadata)
    #     when the file fails validation, and when the local-RKP flow publishes
    #     a freshly issued keybox. Either would turn the symlink into a regular
    #     file and silently unhook the bridge.
    # So: copy, and re-copy from attest_notify. Only when the bytes actually
    # differ, so an unchanged hourly pass does not fire a pointless hot reload
    # (which retires keybox-bound ATTEST_KEY entries).
    _src=/data/adb/tricky_store/keybox.xml
    if [ -s "$_src" ] && ! cmp -s "$_src" "$_kb"; then
        cp -f "$_src" "$_kb.tmp" 2>/dev/null && omk_publish "$_kb" 0600
    fi

    # --- device identity: exactly what an app will ask to have attested ----
    # keymint compares every requested ID with [device] and answers
    # CANNOT_ATTEST_IDS on the first difference, so these are not free to choose:
    # omk_reqid() resolves what the framework requests. The fingerprint below is
    # only the fallback it needs on Android 12 and 13.
    # Module dir first, like sync_patch.sh and the Action: it holds the engine's
    # ACTIVE pif (custom.pif.prop on Fork, pif.prop on inject-s). The config-dir
    # custom.pif.prop is only the saved source of the last import; read ahead of
    # the module-dir pif.prop it kept an old imported identity attested on
    # inject-s after the user went back to the automatic fingerprint.
    _pif=""
    for _f in "$_md/custom.pif.prop" "$_md/pif.prop" /data/adb/tricky_store/custom.pif.prop /data/adb/tricky_store/pif.prop; do
        [ -s "$_f" ] && grep -q '^FINGERPRINT=' "$_f" && { _pif="$_f"; break; }
    done
    _pget() { [ -n "$_pif" ] && sed -n "s/^$1=//p" "$_pif" | head -1 | tr -d '\r"'; }
    _fp=$(_pget FINGERPRINT)
    _brand=$(_pget BRAND);   [ -z "$_brand" ] && [ -n "$_fp" ] && _brand=$(printf '%s' "$_fp" | cut -d/ -f1)
    _model=$(_pget MODEL)
    _device=$(_pget DEVICE)
    _vbkid="${_model}${_device}"       # vb_key seed below: must stay the pif's
    _brand=$(omk_reqid brand "$_brand")
    _manu=$(omk_reqid manufacturer "$(_pget MANUFACTURER)")
    _model=$(omk_reqid model "$_model")
    _device=$(omk_reqid device "$_device")
    _product=$(omk_reqid name "$(_pget PRODUCT)")
    _patch=$(_pget SECURITY_PATCH)

    # --- security patch ---------------------------------------------------
    # The attested patch is the fingerprint's own SECURITY_PATCH, stamped on all
    # four [trust] patch fields, NOT bumped to the current month (that would
    # mismatch the Pixel fingerprint and drop STRONG), and matching what
    # sync_patch.sh writes to the ro.*.security_patch props. With no usable date
    # in the pif we leave OMK's own "auto" resolution alone rather than invent
    # one. An exact date here also makes OMK write ro.build.version.security_patch
    # itself, to the same value sync_patch.sh sets, so the two agree.
    [ -f "$_md/patch_resolve.sh" ] && . "$_md/patch_resolve.sh"
    case "$_patch" in
        [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]) _sys="$_patch" ;;
        *) _sys="" ;;
    esac
    # Per-partition manual overrides from the WebUI (System/Vendor/Boot, empty =
    # the fingerprint date _sys). Lets the user set e.g. an older vendor patch
    # deliberately; with nothing set all four stay identical. boot_patchlevel
    # also takes a decimal u32, but a date is what we always have.
    _psys="$_sys"; _pven="$_sys"; _pboot="$_sys"
    if [ -n "$_sys" ] && command -v pr_partition >/dev/null 2>&1 && command -v as_get >/dev/null 2>&1; then
        _psys=$(pr_partition "$(as_get patch_system)" "$_sys")
        _pven=$(pr_partition "$(as_get patch_vendor)" "$_sys")
        _pboot=$(pr_partition "$(as_get patch_boot)" "$_sys")
    fi

    # --- root of trust: force a locked/Verified boot with a non-zero key -----
    # OMK honours four [trust] fields here: verified_boot_state and device_locked
    # are plain booleans it reports as given, and vb_key / vb_hash take "auto",
    # "random" or exactly 64 hex chars. On an UNLOCKED bootloader "auto" resolves
    # vb_key from ro.boot.vbmeta.public_key_digest, which is all zeros, snapshots
    # that zero digest and reuses it for good: an ORANGE root of trust that never
    # reaches STRONG. Pinning an exact value is the documented way out.
    #
    # The pinned value must NEVER change: OMK binds vb_key, device_locked and
    # verified_boot_state into KeyBlob encryption, so a different key on the next
    # boot makes every existing key unreadable. Hence the st_get/st_set cache is
    # read FIRST and the derivation only ever runs once, so a later fingerprint
    # change does not move it. (The derivation is deterministic and identical to
    # attest/teesim.sh's, so an engine switch lands on the same digest anyway.)
    # Play does not check this against a known OEM key: it only has to be present,
    # 32 bytes and consistent, which a stable synthetic digest satisfies.
    #
    # The state key `omk_vbk` and the no-identity seed "alwaysstrong-omk" are
    # SHARED with attest/cmk.sh on purpose. The two engines encrypt KeyBlobs with
    # the same inputs on the same data root, so flashing one over the other has to
    # land on the same pinned vb_key or every existing key becomes unreadable.
    # Giving this adapter its own names would break exactly that.
    #
    # One thing outranks the cache: the key the engine already encrypted with.
    _vbk=$(omk_engine_vbk)
    [ -z "$_vbk" ] && command -v st_get >/dev/null 2>&1 && _vbk=$(omk_clean "$(st_get omk_vbk)")
    omk_hex64 "$_vbk" || _vbk=""
    # No record of it, after an uninstall and a new install: the engine kept its data,
    # and with it the key pinned back then.
    if [ -z "$_vbk" ]; then
        _vbk=$(omk_clean "$(sed -n 's/^[[:blank:]]*vb_key[[:blank:]]*=[[:blank:]]*"\([^"]*\)".*/\1/p' "$OMK_DATA/config.toml" 2>/dev/null | head -1)")
        omk_hex64 "$_vbk" || _vbk=""
    fi
    if [ -z "$_vbk" ] && command -v resetprop >/dev/null 2>&1; then
        _p=$(omk_clean "$(resetprop ro.boot.vbmeta.public_key_digest 2>/dev/null)")
        omk_hex64 "$_p" && _vbk="$_p"      # a really-locked device: keep its own
    fi
    if [ -z "$_vbk" ]; then
        _seed="$_fp"; [ -n "$_seed" ] || _seed="$_vbkid"; [ -n "$_seed" ] || _seed="alwaysstrong-omk"
        _vbk=$(printf 'AlwaysStrong-vbk:%s' "$_seed" | sha256sum 2>/dev/null | cut -c1-64)
        _vbk=$(omk_clean "$_vbk"); omk_hex64 "$_vbk" || _vbk=""
    fi
    [ -n "$_vbk" ] && command -v st_set >/dev/null 2>&1 && st_set omk_vbk "$_vbk"

    # Pin ro.boot.vbmeta.public_key_digest to the same value so a future harvest
    # (and the other engines, which read the prop) see a non-zero key too. Only
    # when it would change, so a device carrying a genuine digest keeps it.
    if [ -n "$_vbk" ] && command -v resetprop >/dev/null 2>&1; then
        [ "$(omk_clean "$(resetprop ro.boot.vbmeta.public_key_digest 2>/dev/null)")" = "$_vbk" ] ||
            resetprop -n ro.boot.vbmeta.public_key_digest "$_vbk" 2>/dev/null
    fi

    # vb_hash: the same deterministic ro.boot.vbmeta.digest service.sh pins
    # (recovered from the cached boot_hash when the live prop is still zero early
    # in boot). Left untouched when not yet resolvable: OMK's "auto" then computes
    # or generates a non-zero value and pins it itself, and overwriting a value it
    # already pinned for no reason would only cost a keymint restart.
    _vbh=""
    command -v resetprop >/dev/null 2>&1 && _vbh=$(omk_clean "$(resetprop ro.boot.vbmeta.digest 2>/dev/null)")
    omk_hex64 "$_vbh" || _vbh=""
    if [ -z "$_vbh" ] && command -v st_get >/dev/null 2>&1; then
        _c=$(omk_clean "$(st_get boot_hash)"); omk_hex64 "$_c" && _vbh="$_c"
    fi

    # --- apply to config.toml ---------------------------------------------
    # One spec line per key: <section> TAB <key> TAB <already-formatted value>.
    # Only keys with a value we actually resolved go in, so an unresolved field
    # keeps whatever OMK decided for it.
    _spec="trust	verified_boot_state	true
trust	device_locked	true
"
    [ -n "$_vbk" ]   && _spec="$_spec
trust	vb_key	$(omk_str "$_vbk")"
    [ -n "$_vbh" ]   && _spec="$_spec
trust	vb_hash	$(omk_str "$_vbh")"
    if [ -n "$_sys" ]; then
        _spec="$_spec
trust	security_patch	$(omk_str "$_psys")
trust	os_patchlevel	$(omk_str "$_psys")
trust	vendor_patchlevel	$(omk_str "$_pven")
trust	boot_patchlevel	$(omk_str "$_pboot")"
    fi
    [ -n "$_brand" ]  && _spec="$_spec
device	brand	$(omk_str "$_brand")"
    [ -n "$_device" ] && _spec="$_spec
device	device	$(omk_str "$_device")"
    [ -n "$_product" ] && _spec="$_spec
device	product	$(omk_str "$_product")"
    [ -n "$_manu" ]   && _spec="$_spec
device	manufacturer	$(omk_str "$_manu")"
    [ -n "$_model" ]  && _spec="$_spec
device	model	$(omk_str "$_model")"

    # No config.toml yet (keymint writes it on its first run, a second or two
    # after the daemon starts): nothing to edit. attest_start's background pass
    # and the hourly tick both come back for it.
    if [ -s "$_cfg" ] && [ -n "$_spec" ]; then
        # The spec arrives on stdin as awk's FIRST input file ("-"), so no value
        # passes through -v's backslash-escape processing and no temp file is
        # needed. It is never empty, which matters: with an empty first file the
        # FNR==NR test would eat the config's first line as a spec line instead.
        printf '%s\n' "$_spec" | awk '
        function flush_section(   i, k) {
            if (cur == "") return
            for (i = 1; i <= nkeys; i++) {
                if (ksec[i] != cur) continue
                k = cur "|" kname[i]
                if (!(k in seen)) { print kname[i] " = " kval[k]; seen[k] = 1 }
            }
        }
        FNR == NR {
            if ($0 == "") next
            if (split($0, f, "\t") < 3) next
            nkeys++
            ksec[nkeys] = f[1]; kname[nkeys] = f[2]
            kval[f[1] "|" f[2]] = f[3]
            next
        }
        # A [section] header ends the previous section: emit any of its keys the
        # file did not already carry (a safety net: keymint serializes every
        # [trust]/[device] field, so in practice every key is replaced in place).
        /^[ \t]*\[/ {
            flush_section()
            cur = $0; sub(/^[ \t]*\[/, "", cur); sub(/\].*$/, "", cur)
            print; next
        }
        {
            if (cur != "" && index($0, "=") > 0) {
                k = $0; sub(/=.*$/, "", k)
                gsub(/^[ \t]+/, "", k); gsub(/[ \t]+$/, "", k)
                if ((cur "|" k) in kval) {
                    print k " = " kval[cur "|" k]
                    seen[cur "|" k] = 1
                    next
                }
            }
            print
        }
        END { flush_section() }
        ' - "$_cfg" > "$_cfg.tmp" 2>/dev/null
        # Only publish a result that is plausible (non-empty and still carries the
        # generated secrets) and that actually differs. A no-op rewrite would
        # cost a keymint restart on every hourly pass.
        if [ -s "$_cfg.tmp" ] && grep -q '^[[:blank:]]*root_kek_seed' "$_cfg.tmp"; then
            if cmp -s "$_cfg.tmp" "$_cfg"; then
                rm -f "$_cfg.tmp" 2>/dev/null
            else
                omk_publish "$_cfg" 0660
                # [device], os_version, vb_key, vb_hash, verified_boot_state and
                # device_locked only take effect when keymint restarts (the four
                # patch levels hot-apply, but only if nothing else in [trust]
                # changed in the same save). The keymint daemon polls this trigger
                # every 2 s and respawns the service, so one touch covers all of
                # them. Nothing is touched for the injector: a `scoop` change is
                # hot-applied to new requests, and restart.injector would kill
                # keystore2 to re-inject.
                : > "$OMK_STATE/restart.keymint" 2>/dev/null
            fi
        else
            rm -f "$_cfg.tmp" 2>/dev/null
        fi
    fi

    # --- target apps -> injector.toml `scoop` ------------------------------
    # target.txt is TrickyStore's format, NOT OMK's. It carries syntax OMK
    # rejects: a trailing "!" (force-generate, and its docs spell out that the
    # TrickyStore generate suffix is not interpreted) or "?" (leaf-hack) on a
    # package, and "[keybox.xml]" marker lines that select a per-app keybox and
    # are not package ids at all. Sanitise every line.
    #
    # `scoop` here accepts EXACT PACKAGE NAMES ONLY. This is the one place the
    # adapter is narrower than attest/cmk.sh, which may also emit package@user_id
    # and uid:<full android uid>: the fork added both, upstream's Configuration
    # Guide states plainly that no label, partial name or wildcard is accepted,
    # and its injector config has no `users` field to hold a per-user selection.
    # An entry it cannot resolve is not a parse error (it just never matches), so
    # emitting one would not break the file, only mislead whoever reads it later.
    _apps=""
    _add_app() {   # de-dup, then append one already-validated entry
        case "$_apps" in *"\"$1\","*) return ;; esac
        _apps="$_apps  \"$1\",
"
    }
    if [ -f "$_tgt" ]; then
        while IFS= read -r _line || [ -n "$_line" ]; do
            _line=$(printf '%s' "$_line" | tr -d ' \t\r')
            case "$_line" in ''|'#'*|'['*) continue ;; esac   # blanks, comments, [keybox] markers
            _line=${_line%!}; _line=${_line%\?}               # strip TrickyStore force/leaf suffix
            _line=${_line%%@*}                                # drop a per-user suffix: not supported here
            case "$_line" in *.*) : ;; *) continue ;; esac    # must look like a package id
            _valid=$(printf '%s' "$_line" | grep -oE '^[A-Za-z0-9_.]+$')
            [ -n "$_valid" ] && _add_app "$_valid"
        done < "$_tgt"
    fi
    # Always cover the Play Integrity core. cmk.sh additionally pins their real
    # uids, because package-name targeting alone can miss GMS/DroidGuard (multi
    # user, shared uid, resolution timing at boot). There is no uid: token here,
    # so the equivalent cover is upstream's own shared-identity rule: listing any
    # one package of a shared UID selects the whole UID, and gms/gsf/vending are
    # all listed, so the group is covered even when one name resolves late.
    for _p in com.google.android.gms com.android.vending com.google.android.gsf; do
        _add_app "$_p"
    done
    _arr="scoop = [
$_apps]
"

    # [[:blank:]] for the reason omk_strip_fork_keys spells out: a hand-indented
    # `scoop` must not miss this test and send us down the else branch, which
    # would overwrite a file the user edited with the template.
    if [ -s "$_inj" ] && grep -q '^[[:blank:]]*scoop[[:blank:]]*=' "$_inj"; then
        # Replace just the scoop array and keep every other setting: [main],
        # [filter], [intercept] and any [scoop.<package>] subtable are OMK's own
        # and a user may have changed them. Unknown keys are rejected by its
        # parser, so a wholesale rewrite would also have to track upstream's
        # schema forever. (The fork-only keys were already taken out at the top
        # of this function, so what survives here is all schema-valid.)
        printf '%s' "$_arr" | awk '
        FNR == NR { arr = arr $0 "\n"; next }
        skip == 1 { if ($0 ~ /\]/) skip = 0; next }
        /^[ \t]*scoop[ \t]*=/ {
            printf "%s", arr
            if ($0 !~ /\]/) skip = 1       # multi-line array: eat up to the "]"
            next
        }
        { print }
        ' - "$_inj" > "$_inj.tmp" 2>/dev/null
        if [ -s "$_inj.tmp" ] && ! cmp -s "$_inj.tmp" "$_inj"; then
            omk_publish "$_inj" 0600
        else
            rm -f "$_inj.tmp" 2>/dev/null
        fi
    else
        # First install (or a file with no scoop key at all, which we cannot
        # patch because scoop is top-level and must sit above every [section]):
        # write the full file from upstream's template values. version = 1 and
        # the [main]/[filter]/[intercept] defaults below are verbatim from the
        # injector.toml in upstream's own zip: the safe set, not our invention.
        # Note what is NOT here, next to the attest/cmk.sh version of this block:
        # attestation_generation_delay_ms and operation_start_delay_ms. Those are
        # the fork's additions, and this parser rejects an unknown field, so
        # writing them would leave routing disabled on the very first boot.
        {
            printf '# Generated by AlwaysStrong from /data/adb/tricky_store/target.txt.\n'
            printf '# Targets: exact package names only (all users).\n'
            printf 'version = 1\n\n'
            printf '%s\n' "$_arr"
            # log_level is the ONE value here not taken from upstream's template,
            # which ships "debug". At debug the injector writes several lines per
            # keystore binder transaction, each naming the calling package and uid:
            # measured at 1.5 MB in six minutes on a real device, 4312 debug lines
            # to 25 warnings, and that formatting sits in the hot path of every
            # key operation on the device. "info" is no answer either, since its
            # route lines still name every package. warn keeps failures visible
            # and nothing else. Raise it by hand in injector.toml when debugging:
            # this block only runs on a first install, so an edit survives.
            printf '[main]\nenabled = true\nlog_level = "warn"\n\n'
            printf '[filter]\nenabled = true\ndeny_packages = []\n'
            printf 'block_android_package = true\nallow_unknown_package = false\n\n'
            printf '[intercept]\nget_security_level = true\nget_key_entry = true\n'
            printf 'update_subcomponent = true\nlist_entries = true\ndelete_key = true\n'
            printf 'grant = true\nungrant = true\nget_number_of_entries = true\n'
            printf 'list_entries_batched = true\nget_supplementary_attestation_info = true\n'
        } > "$_inj.tmp" 2>/dev/null
        [ -s "$_inj.tmp" ] && omk_publish "$_inj" 0600
    fi
}

attest_install() {
    # 64-bit only: keymint and the keystore2 injection are both 64-bit.
    case "$ARCH" in
        arm64|x64) : ;;
        *) ui_print "⚠️ OhMyKeymint is 64-bit only, $ARCH can't run it"
           ui_print "⚠️ use a -tee or -TSOSS build on this device"
           return 0 ;;
    esac
    # Android 13 (API 33) minimum, upstream's own MIN_SDK: its keystore2 AIDL
    # surface is the Android 13 one. (The CustomMyKeymint fork goes one release
    # lower, to Android 12.) Say so here rather than install something that never
    # routes a request.
    if [ -n "${API:-}" ] && [ "$API" -lt 33 ] 2>/dev/null; then
        ui_print "⚠️ OhMyKeymint needs Android 13 or newer (SDK 33), this is $API"
        ui_print "⚠️ use a -tee, -TSOSS or -CMK build on this device"
        return 0
    fi
    # Stage the whole omk/ payload from the flashed zip.
    unzip -qqo "$ZIPFILE" 'omk/*' -d "$MODPATH" 2>/dev/null
    # Keep only this device's ABI; the other one's ~9 MB of binaries is dead weight.
    for _abi in arm64-v8a x86_64; do
        [ "$_abi" = "$ABI_DIR" ] || rm -rf "$MODPATH/omk/libs/$_abi" 2>/dev/null
    done
    chmod -R 0755 "$MODPATH/omk" 2>/dev/null

    # The release zip ships arm64-v8a only. On x86_64 there is no payload to run.
    if [ ! -f "$MODPATH/omk/libs/$ABI_DIR/keymint" ]; then
        ui_print "⚠️ no OhMyKeymint payload for $ABI_DIR"
        ui_print "⚠️ this build is arm64-v8a only, use a -tee or -TSOSS build here"
        return 0
    fi

    # Seed the two persistent roots the way upstream's own installer does.
    mkdir -p "$OMK_DATA" "$OMK_STATE"
    chmod 0770 "$OMK_DATA" 2>/dev/null
    chown 1017:1017 "$OMK_DATA" 2>/dev/null
    # Stale triggers from a previous install would restart both services on the
    # first tick, and a leftover hot-update binary would shadow the one we just
    # installed (the daemons prefer $OMK_STATE/keymint and $OMK_STATE/inject).
    rm -f "$OMK_STATE/restart.keymint" "$OMK_STATE/restart.injector" \
          "$OMK_STATE/restart.all" "$OMK_STATE/keymint" "$OMK_STATE/inject" \
          "$OMK_STATE/injector" 2>/dev/null
    # Convenience symlink upstream's installer creates; its tooling expects it,
    # so the name is upstream's "omkdata" and not ours to rename.
    [ -e "$OMK_STATE/omkdata" ] || ln -s "$OMK_DATA" "$OMK_STATE/omkdata" 2>/dev/null

    # Write injector.toml now so routing is right on the very first boot. The
    # keybox copy and the config.toml edit are best-effort here: customize.sh
    # seeds /data/adb/tricky_store/keybox.xml only AFTER this runs, and
    # config.toml does not exist until keymint's first run. Both are picked up by
    # attest_start's background pass.
    omk_gen_config
    ui_print "OhMyKeymint installed ($ABI_DIR)"
}

# Start one of upstream's daemon scripts if its role is not already taken.
#
# The pid file is written HERE, unlike attest/cmk.sh. That is the one real
# behavioural difference between the two engines' supervisors: the fork's daemons
# self-lock (mkdir $OMK_STATE/<role>-daemon.lock, then `echo $$ > <role>.pid`),
# upstream's do neither, so its own service.sh records `$!` for them. We ship our
# service.sh and not upstream's, so if this did not write the file nothing would,
# attest_alive would read "dead" forever and the watchdog would start a daemon a
# minute for the rest of the boot.
#
# It also means a lost race really does duplicate the service here, so the
# cmdline-verified check below has to come first and upstream's own
# post-fs-data.sh (which blindly deletes both pid files at every boot stage,
# including a KernelSU userspace restart with the daemons still alive) is
# deliberately not shipped. The write is not atomic with the fork, but the only
# reader is the next pass of this same function, seconds later at the earliest.
omk_start_daemon() {
    omk_pid_alive "$2" "${1##*/}" && return 0
    rm -f "$2" 2>/dev/null
    sh "$1" >/dev/null 2>&1 &
    echo $! > "$2" 2>/dev/null
    return 0
}

# True when the pid in file $1 is alive AND is really running omk/$2. A bare
# kill -0 would be satisfied by whatever process inherited a recycled pid. The
# cmdline is `sh <path>/omk/<name>`, so match the argument on its tail rather
# than on a full path: the module dir differs between /data/adb/modules and a
# pending modules_update, and the daemon recorded whichever one started it.
omk_pid_alive() {
    _p=$(cat "$1" 2>/dev/null)
    case "$_p" in ''|*[!0-9]*) return 1 ;; esac
    kill -0 "$_p" 2>/dev/null || return 1
    [ -r "/proc/$_p/cmdline" ] || return 1
    # Anchored on the end of the argument so the keymint daemon ("…/omk/daemon")
    # is never satisfied by the injector's ("…/omk/daemon-injector").
    tr '\0' '\n' < "/proc/$_p/cmdline" 2>/dev/null | grep -qE "/omk/$2\$"
}

# Both daemons, plus a background pass that bridges config.toml once keymint has
# written it. Idempotent: omk_start_daemon verifies the recorded pid's cmdline
# before deciding a role is taken, and the bridge's pid lives in
# alwaysstrong/state (omk_loop=..., the same key attest/cmk.sh uses, so
# collect_logs.sh reads one key for either engine), so the early start and the
# watchdog never stack two of them.
attest_start() {
    _home="${MODDIR:-$MODPATH}/omk"
    [ -f "$_home/daemon" ] || return 1
    mkdir -p "$OMK_STATE" 2>/dev/null
    omk_start_daemon "$_home/daemon"          "$OMK_STATE/keymint-daemon.pid"
    omk_start_daemon "$_home/daemon-injector" "$OMK_STATE/injector-daemon.pid"

    # keymint generates config.toml (with its per-device [crypto] secrets and the
    # REAL device identity) a second or two into its first run, so there is
    # nothing to edit at install time. Wait for it here and bridge immediately,
    # instead of leaving the first boot attesting the real device until the hourly
    # tick. service.sh has sourced as_store.sh before this runs; without it the
    # guard simply lets the pass start.
    # Magisk's busybox answers "alive" to kill -0 with an empty pid.
    if ! { command -v st_get >/dev/null 2>&1 && _ol=$(st_get omk_loop) && [ -n "$_ol" ] &&
           kill -0 "$_ol" 2>/dev/null; }; then
        ( _i=0
          while [ "$_i" -lt 30 ]; do
              # On "auto" also wait for the key keymint picks, see omk_engine_vbk.
              if [ -s "$OMK_DATA/config.toml" ]; then
                  [ -s "$OMK_DATA/data/vbmeta_state.toml" ] && break
                  grep -q '^[[:blank:]]*vb_key[[:blank:]]*=[[:blank:]]*"auto"' "$OMK_DATA/config.toml" || break
              fi
              sleep 2
              _i=$((_i + 1))
          done
          omk_gen_config ) >/dev/null 2>&1 &
        command -v st_set >/dev/null 2>&1 && st_set omk_loop "$!"
    fi
    return 0
}

# Both supervisors have to be up: keymint alone serves nothing if the injector
# never routes a caller to it, and the injector alone routes callers at a service
# that is not there. Keyed on the supervisors, not on the keymint process, because
# the supervisor is what respawns a crashed keymint, and restarting it while keymint
# crash-loops would only add churn.
attest_alive() {
    omk_pid_alive "$OMK_STATE/keymint-daemon.pid"  daemon &&
    omk_pid_alive "$OMK_STATE/injector-daemon.pid" daemon-injector
}

# keybox.xml / target.txt changed: re-copy the keybox, regenerate `scoop` and
# re-push the identity/patch bridge (see omk_gen_config for why the keybox has to
# be a copy and not a symlink).
attest_notify() { omk_gen_config; }
