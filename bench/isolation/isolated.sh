#!/bin/sh
# Runs a command in a network namespace that has ONLY loopback (no route to the internet or the host proxy).
# Third-party browser binaries under test are additionally started as an unprivileged user by the harness.
#   bench/isolation/isolated.sh <command> [args...]
here="$(cd "$(dirname "$0")" && pwd)"
exec unshare -n -- sh -c 'python3 -I "$0/lo_up.py" && shift 0 && exec "$@"' "$here" "$@"
