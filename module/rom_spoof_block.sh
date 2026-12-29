#!/system/bin/sh
# Block ROM-level Play Integrity spoof engines.
#
# Custom ROMs (LineageOS, EvolutionX, PixelOS, ...) ship their own pixel-prop /
# pihook / entryhook spoofers that fight ours: they re-set Build.* every boot,
# corrupt the attestation chain, and on STRONG checks the leaked extra hooks
# get flagged. We disable the ROM engines so AlwaysStrong is the single
# source of truth for the spoofed fingerprint.
#
# Opt-out:  rom_spoof_block=0 in alwaysstrong/config (WebUI Advanced tab).
# Called from post-fs-data.sh (early, before GMS starts).

CONFIG_DIR=/data/adb/tricky_store
MODPATH="${MODPATH:-${0%/*}}"
[ -f "$MODPATH/as_store.sh" ] && . "$MODPATH/as_store.sh"

# Phase selector: "props" (default, post-fs-data) disables the prop-based ROM
# spoofers with resetprop; "settings" (after sys.boot_completed, from service.sh)
# clears ProjectInfinity-X's newer Settings.Secure spoof config, which resetprop
# cannot reach. The detection gate below applies to both. "revert" undoes both
# phases: uninstall.sh runs it, and so does the WebUI when the toggle goes off.
MODE="${1:-props}"

# Every toggle this script forces, as name=value. The set pass, the wipe's
# keep-list and the revert all read this one list. They used to be three
# hand-kept copies, and the copies drifted: uninstall left six of these behind
# (so the ROM's own spoof stayed off for good), and the wipe deleted the two
# slots seeded below (SPOOF_SEED) in the same run that seeded them.
#
# IMPORTANT: on Infinity-X these read with a default of TRUE, so an ABSENT prop
# means the ROM spoof is ON. persist.sys.pixelprops.gms is the master switch:
# false turns off both the GMS Build spoof and the keybox attestation hooks;
# persist.sys.pixelprops turns off the general Pixel-props spoof. On the Android
# 15 branch (PropsHooksUtils) persist.sys.pixelprops.all is the master switch and
# gates the Pixel-5a Build spoof on GMS processes that .gms alone does NOT stop;
# .gphotos defaults TRUE too. They must be SET to false, never deleted.
# The list + values mirror PlayIntegrityFork's common_setup.sh (osm0sis), plus
# ProjectInfinity-X's own PixelPropsUtils / KeyboxImitationHooks switches.
SPOOF_OFF="
persist.sys.pihooks.disable.gms_props=true
persist.sys.pihooks.disable.gms_key_attestation_block=true
persist.sys.entryhooks_enabled=false
persist.sys.spoof.gms=false
persist.sys.pixelprops=false
persist.sys.pixelprops.gms=false
persist.sys.pixelprops.gapps=false
persist.sys.pixelprops.google=false
persist.sys.pixelprops.pi=false
persist.sys.pixelprops.qsb=false
persist.sys.pixelprops.all=false
persist.sys.pixelprops.gphotos=false
persist.sys.gameprops.enabled=false
persist.sys.pixelprops.vending=false
persist.sys.pp.gms=false
persist.sys.pp.finsky=false
"
# Slots seeded with an empty value on PropImitationHooks ROMs (see the props
# phase), and only when the ROM has not set them itself.
SPOOF_SEED="persist.sys.pihooks.first_api_level persist.sys.pihooks.security_patch"

BKDIR="$CONFIG_DIR/alwaysstrong/rom_secure_backup"
# Where the Settings.Secure backups wait when they cannot be restored yet (an
# uninstall runs at early boot, before the Settings provider is up). Outside
# alwaysstrong/, which uninstall.sh deletes.
PENDING="$CONFIG_DIR/rom_secure_restore"

settings_up() {
    [ "$(getprop sys.boot_completed 2>/dev/null)" = "1" ] || return 1
    settings get secure android_id >/dev/null 2>&1
}

# restore_secure DIR: put back every Settings.Secure value backed up in DIR (one
# file per key), then drop DIR. Stops at the first failure and keeps DIR, so
# nothing is lost when the provider goes away halfway.
restore_secure() {
    [ -d "$1" ] || return 0
    for _f in "$1"/*; do
        [ -f "$_f" ] || continue
        _k=${_f##*/}
        _v=$(cat "$_f")
        # "__ABSENT__" marks a key we forced OFF (spoof_pif_enabled) that the ROM
        # had left unset: restore = delete it so the ROM's own default returns.
        if [ "$_v" = "__ABSENT__" ]; then
            settings delete secure "$_k" >/dev/null 2>&1 || return 1
        else
            settings put secure "$_k" "$_v" >/dev/null 2>&1 || return 1
        fi
    done
    rm -rf "$1" 2>/dev/null
    return 0
}

if [ "$MODE" = "revert" ]; then
    # Props: only clear one that STILL holds the exact value we wrote, so a value
    # the ROM or the user set for themselves is never clobbered. Takes effect on
    # the next boot.
    for _kv in $SPOOF_OFF; do
        [ "$(resetprop "${_kv%%=*}" 2>/dev/null)" = "${_kv#*=}" ] \
            && resetprop -p --delete "${_kv%%=*}" 2>/dev/null
    done
    for _p in $SPOOF_SEED; do
        [ -z "$(resetprop "$_p" 2>/dev/null)" ] && resetprop -p --delete "$_p" 2>/dev/null
    done

    # Settings.Secure: `settings` only works once the system is up. A root manager
    # runs uninstall.sh at early boot, where every put/delete fails with "Can't
    # find service: settings"; the restore used to be attempted there anyway and
    # the backups were deleted right after, so the ROM's own spoofer stayed
    # disabled for good. Restore now when the provider answers; otherwise park the
    # backups outside alwaysstrong/ and finish from a detached job once the device
    # has booted. The job holds no descriptor of the caller, so a manager waiting
    # on this script's output is not kept waiting with it.
    if [ -d "$BKDIR" ] || [ -d "$PENDING" ]; then
        if [ -d "$BKDIR" ]; then
            rm -rf "$PENDING" 2>/dev/null
            mv "$BKDIR" "$PENDING" 2>/dev/null || PENDING="$BKDIR"
        fi
        if command -v settings >/dev/null 2>&1; then
            if settings_up; then
                restore_secure "$PENDING"
            else
                (
                    _i=0
                    until settings_up; do
                        _i=$((_i+1)); [ "$_i" -gt 180 ] && exit 0
                        sleep 5
                    done
                    restore_secure "$PENDING"
                ) </dev/null >/dev/null 2>&1 &
            fi
        fi
    fi
    exit 0
fi

as_on rom_spoof_block || exit 0

GMS_PROPS_FILE="/data/system/gms_certified_props.json"

# Detection — only act if a ROM spoof engine (or a spoofing custom ROM) is
# present. The prop/version list mirrors PlayIntegrityFork's common_setup.sh
# (osm0sis), which tracks the current AOSPA / PixelOS / Afterlife / EvolutionX /
# crDroid PropImitationHooks / PixelPropsUtils engines.
gate=0
pih=0   # a PropImitationHooks ROM: the ones the seeding below is meant for
resetprop 2>/dev/null | grep -qE 'persist\.sys\.(pihooks|entryhooks|spoof|pixelprops|pp)' && gate=1
[ -n "$(resetprop ro.aospa.version 2>/dev/null)" ] && { gate=1; pih=1; }
[ -n "$(resetprop net.pixelos.version 2>/dev/null)" ] && { gate=1; pih=1; }
[ -n "$(resetprop ro.afterlife.version 2>/dev/null)" ] && { gate=1; pih=1; }
[ -f "$GMS_PROPS_FILE" ] && { gate=1; pih=1; }
# ProjectInfinity-X bakes its PixelPropsUtils into the framework and its
# switches (persist.sys.pixelprops / .gms) default to ON when the prop is
# ABSENT, so a fresh boot shows no spoof prop for the grep above. Detect the
# ROM by its own identity instead (ro.build.display.id carries the ROM name).
_inf=""
for _rp in ro.build.display.id ro.build.version.incremental ro.infinity.version; do
    case "$(resetprop "$_rp" 2>/dev/null)" in *[Ii]nfinity*) gate=1; _inf=1; break ;; esac
done
# clean_rom_traces replaces ro.build.display.id; the ROM's own one is in state
case "$(st_get rom_display_id 2>/dev/null)" in *[Ii]nfinity*) gate=1; _inf=1 ;; esac
[ "$gate" = "0" ] && exit 0
infinity=0
[ -n "$_inf" ] && infinity=1

# ---- Phase: Settings.Secure (ProjectInfinity-X Android 16 / 17) --------------
# Current Infinity-X builds (Android 16 since Sept 2026, Android 17) dropped the
# persist.sys.pixelprops scheme for a Settings.Secure system service
# (PlayIntegritySpoofService / AxSpoofManagerService). The spoof is OFF unless
# spoof_pif_config is populated, and resetprop cannot see these, so the prop phase
# below is a no-op on those builds. Clear the ROM's spoof config so AlwaysStrong is
# the only spoofer. Back up each non-empty value once (one file per key) so
# uninstall.sh can restore it; a key already absent is left untouched. These keys
# are Infinity-specific, so on any other ROM every get returns null and this is a
# no-op. Runs from service.sh after boot_completed, where `settings` works.
if [ "$MODE" = "settings" ]; then
    command -v settings >/dev/null 2>&1 || exit 0
    # Backups parked by a revert that never got to restore them (the device was
    # shut down first) are still the ROM's original values: take them back, or the
    # values backed up below would be the already-cleared ones.
    [ -d "$PENDING" ] && [ ! -d "$BKDIR" ] && mv "$PENDING" "$BKDIR" 2>/dev/null

    # MASTER KILL SWITCH (Infinity-X "mid-2026" A16 schema): spoof_pif_enabled gates
    # the whole PlayIntegritySpoofService. Two traps make a plain delete wrong here:
    #   1. Its default when the key is ABSENT is !isPixelDevice, i.e. ENABLED on our
    #      non-Pixel users -- so deleting it re-enables the spoof.
    #   2. The Play Store spoof is NOT a key of its own: it is the spoofVendingBuild
    #      field INSIDE spoof_pif_config and defaults to TRUE. Merely deleting
    #      spoof_pif_config makes this schema fall back to a hardcoded Pixel profile
    #      that STILL spoofs Play Store (the "Play Store spoof survives reboot" bug).
    # So force it OFF with a SET, which also neutralizes the default-profile fallback.
    # Unwatched no-op on the A17 schema (no such key there; that path is handled by
    # clearing spoof_pif_config below). Back up the prior value -- "__ABSENT__" when
    # the key was unset -- so uninstall.sh restores the ROM's own state exactly.
    _pe=$(settings get secure spoof_pif_enabled 2>/dev/null)
    case "$_pe" in
        0) : ;;   # already disabled: nothing to change or back up
        *)
            mkdir -p "$BKDIR" 2>/dev/null
            if [ ! -f "$BKDIR/spoof_pif_enabled" ]; then
                case "$_pe" in ''|null) printf '%s' "__ABSENT__" ;; *) printf '%s' "$_pe" ;; esac \
                    > "$BKDIR/spoof_pif_enabled"
            fi
            settings put secure spoof_pif_enabled 0 2>/dev/null ;;
    esac

    # Clear the ROM's spoof config blobs (REAL keys only). On the A17 schema an empty
    # spoof_pif_config sets mConfigLoaded=false and the spoof stops; on A16 the enable
    # switch above already neutralized it. spoof_pif_vending and keybox_data were never
    # real Settings keys (the Play Store spoof is the in-blob spoofVendingBuild field;
    # the keybox is spoof_trickystore_keybox) and have been dropped. Back up each
    # non-empty value once so uninstall.sh can restore it.
    for k in spoof_pif_config spoof_pif_photos spoof_pif_netflix \
             spoof_pif_snapchat spoof_gameprops_config spoof_trickystore_target \
             spoof_trickystore_keybox spoof_trickystore_patch; do
        v=$(settings get secure "$k" 2>/dev/null)
        [ "$v" = "null" ] && v=""
        [ -n "$v" ] || continue
        mkdir -p "$BKDIR" 2>/dev/null
        [ -f "$BKDIR/$k" ] || printf '%s' "$v" > "$BKDIR/$k"
        settings delete secure "$k" 2>/dev/null
    done
    exit 0
fi

# stored NAME: true when the prop is saved in the persistent storage.
stored() {
    grep -qaF "$1" /data/property/persistent_properties 2>/dev/null || [ -f "/data/property/$1" ]
}

set_persist() {
    resetprop -n -p "$1" "$2" 2>/dev/null
}

# --- Which toggles does this ROM read? ------------------------------------
# A toggle is a trace of its own: detectors flag the NAME (persist.sys.spoof.gms,
# persist.sys.pixelprops.{pi,gms,gapps,google}) whatever the value is. Writing one
# no hook reads blocks nothing and only leaves the trace, so list the names the
# framework really contains, and set those alone.
#
# The names sit as plain strings in the uncompressed dex inside the framework
# jars. The scan takes a few seconds, so its result is kept until the jars change.
# When the jars cannot be read that way, READS stays empty and every toggle is
# set, as before.
READS=""
READS_FILE="$CONFIG_DIR/alwaysstrong/rom_spoof_reads"
load_reads() {
    _g=/system/bin/grep; [ -x "$_g" ] || return 0
    _key="# 1 $(stat -c '%s.%Y' /system/framework/framework.jar /system/framework/services.jar 2>/dev/null | tr '\n' ' ')$(resetprop ro.system.build.date.utc 2>/dev/null)"
    if [ "$(head -n 1 "$READS_FILE" 2>/dev/null)" != "$_key" ]; then
        # a name every framework has: not found = the dex is compressed
        "$_g" -qaF persist.sys.timezone /system/framework/framework.jar /system/framework/services.jar 2>/dev/null || return 0
        _re='persist\.sys\.(pihooks|entryhooks|spoof|pixelprops|pp\.|gameprops)'
        {
            echo "$_key"
            for _j in $("$_g" -laE "$_re" /system/framework/*.jar /system_ext/framework/*.jar 2>/dev/null); do
                tr '\0' '\n' < "$_j" | "$_g" -aoE "${_re}[A-Za-z0-9_.]*\$"
            done | sort -u
            echo "# end"
        } > "$READS_FILE.new" 2>/dev/null
        mv -f "$READS_FILE.new" "$READS_FILE" 2>/dev/null
    fi
    [ "$(tail -n 1 "$READS_FILE" 2>/dev/null)" = "# end" ] && READS=$(cat "$READS_FILE")
}

# wanted NAME: true when the toggle has to be there to keep the ROM's spoof off.
wanted() {
    # Infinity-X spoofs when its toggles are absent: always set the full list.
    [ "$infinity" = 1 ] && return 0
    [ -z "$READS" ] && return 0
    # Blackiron reads .gms with a default of false wherever it spoofs or blocks
    # attestation (checked in its framework, 6.0), so absent is off there. Other
    # ROMs may default to true, and keep the explicit false.
    if [ "$1" = persist.sys.pixelprops.gms ]; then
        case "$(resetprop ro.lineage.version 2>/dev/null)" in Blackiron-6.*) return 1 ;; esac
    fi
    for _r in $READS; do
        [ "$_r" = "$1" ] && return 0
        # a name built at runtime: "persist.sys.pixelprops." + something
        case "$_r" in persist.*.) case "$1" in "$_r"*) return 0 ;; esac ;; esac
    done
    return 1
}
load_reads

# Seed empty values for hooks that PihookGMS/EntryHooks read at startup, so
# the engine sees the slot already occupied and bails instead of writing its
# own. Skip if already set (don't clobber whatever the ROM has). Only on the
# ROMs PlayIntegrityFork's common_setup.sh does this for (AOSPA, PixelOS,
# Afterlife, or a gms_certified_props.json); anywhere else the two slots are
# just leftovers for the wipe below, as they always were.
KEEP=" "
if [ "$pih" = "1" ]; then
    for hook in $SPOOF_SEED; do
        resetprop 2>/dev/null | grep -qF "[$hook]" || set_persist "$hook" ""
        KEEP="$KEEP$hook "
    done
fi

# Hard-disable the known ROM spoof toggles (SPOOF_OFF, at the top), and take back
# the ones this ROM has no use for: PlayIntegrityFork's common_setup.sh writes its
# whole list right before this script runs, and older versions of ours did too.
for _kv in $SPOOF_OFF; do
    _p=${_kv%%=*}
    if wanted "$_p"; then
        set_persist "$_p" "${_kv#*=}"
        KEEP="$KEEP$_p "
    elif [ "$(resetprop "$_p" 2>/dev/null)" = "${_kv#*=}" ]; then
        resetprop -p --delete "$_p" 2>/dev/null
    fi
done

# Wipe any LEFTOVER pihook/pixelprops props we did not explicitly set, to keep
# the prop table clean of spoof-engine identity markers that PI could
# fingerprint on (e.g. persist.sys.pihooks_MODEL holding a spoofed value).
#
# The toggles we just set are skipped. Deleting them would drop them back to
# their enabled-by-default state: that was the Infinity-X bug where our own
# post-fs-data pass set persist.sys.pixelprops.gms=false and then this wipe
# removed it, so the ROM spoof silently came back after every reboot.
# The slots seeded above are skipped as well: the wipe used to delete them right
# after they were seeded, which made the seeding a no-op.
getprop 2>/dev/null | grep -E '(pihook|pixelprops)' | sed 's/^\[\(.*\)\]:.*/\1/' | \
while IFS= read -r prop; do
    [ -z "$prop" ] && continue
    case "$KEEP" in *" $prop "*) continue ;; esac
    # A deleted prop leaves a hole in the prop area, an emptied one does not, and
    # both read as unset. Only for a prop that comes from build.prop: one that is
    # stored in /data has to be deleted to be gone.
    if as_on clean_rom_traces && ! stored "$prop"; then
        resetprop -n "$prop" "" 2>/dev/null
    else
        resetprop -p --delete "$prop" 2>/dev/null || true
    fi
done

exit 0
