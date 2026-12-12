#!/usr/bin/env bash
# Repeatable fixed-sample verification for bounded declaration traversal (UID 70).
#
# Runs the same fixed samples and the same independent manifest:
#   1. one in-process sweep with 20 lifecycle rounds (full gate output);
#   2. three fresh-process replays with 5 rounds each, proving the result does
#      not depend on cache, call order or residue from a previous request.
#
# Exit code is non-zero if any gate run fails. Logs are written next to this
# script's repository under /tmp when available.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
GATE="${SCRIPT_DIR}/verify-bounded-declarations.js"
LOG_DIR="${TMPDIR:-/tmp}/csstree-uid70-verify"
mkdir -p "${LOG_DIR}"

NODE_BIN="${NODE:-node}"
echo "[uid70] node: $("${NODE_BIN}" --version)  root: ${ROOT_DIR}"
echo "[uid70] fixed sample: fixtures/bounded/wide-8192.css (8192 declarations + .after rule)"
echo "[uid70] policy: MAX_DECLARATIONS=4096 (rejection at declaration #4097, offset 40962)"

echo
echo "=== run 1/4: full in-process gate (20 rounds) ==="
"${NODE_BIN}" "${GATE}" --rounds=20 | tee "${LOG_DIR}/gate-r20.log"

for i in 2 3 4; do
    echo
    echo "=== run ${i}/4: fresh process replay (5 rounds) ==="
    log="${LOG_DIR}/gate-fresh-${i}.log"
    "${NODE_BIN}" "${GATE}" --rounds=5 >"${log}" 2>&1
    summary="$(grep '^SUMMARY' "${log}")"
    result="$(grep '^GATE RESULT' "${log}")"
    echo "${result}"
    echo "${summary}"
    if ! grep -q '"status":"complete"' <<<"${summary}"; then
        echo "[uid70] fresh run ${i} did not report status=complete; see ${log}" >&2
        cat "${log}" >&2 || true
        exit 1
    fi
done

echo
echo "[uid70] ALL FIXED-SAMPLE REPEAT RUNS PASSED (4 processes/sweeps, same manifest)"
echo "[uid70] logs: ${LOG_DIR}"
