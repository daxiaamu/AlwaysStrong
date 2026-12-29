#!/bin/sh
set -eu

ROOT=$(CDPATH= cd "$(dirname "$0")/.." && pwd)
. "$ROOT/attest/trickystoreoss.sh"

fail() {
    printf 'not ok - %s: %s\n' "$name" "$1" >&2
    exit 1
}

st_get() {
    [ "$1" = ts_loop ] || fail "unexpected state key"
    printf '%s\n' "$saved_pid"
    return "$lookup_status"
}

st_set() {
    [ "$1" = ts_loop ] || fail "unexpected state key"
    started_pid=$2
}

# Model the affected BusyBox: an empty PID also appears alive.
kill() {
    probe_count=$((probe_count + 1))
    [ "$1" = -0 ] && { [ -z "$2" ] || [ "$2" = 4242 ]; }
}

# Never enter a module directory or execute a native daemon.
cd() { return 1; }
MODDIR=unused

run_case() (
    name=$1
    saved_pid=$2
    lookup_status=$3
    expected=$4
    expected_probes=$5
    started_pid=
    probe_count=0

    attest_start
    actual=skip
    if [ -n "$started_pid" ]; then
        actual=start
        if wait "$started_pid"; then
            fail "background loop bypassed the mocked cd"
        fi
    fi
    [ "$actual" = "$expected" ] || fail "expected $expected, got $actual"
    [ "$probe_count" -eq "$expected_probes" ] ||
        fail "expected $expected_probes liveness probes, got $probe_count"
    printf 'ok - %s\n' "$name"
)

run_case "absent or empty marker" "" 0 start 0
run_case "dead marker" 12345 0 start 1
run_case "live marker" 4242 0 skip 1
run_case "failed lookup with live-looking output" 4242 1 start 0
