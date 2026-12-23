#!/usr/bin/env bash
# The two steps of calibrate.yml, which runs many worlds side by side to see how they develop.
#
#   calibrate.sh plan   hands the seeds and years in scripts/calibration.json to the jobs
#   calibrate.sh run    runs the worlds of one job: SEED holds their seeds, separated by commas, YEARS the length
#
# It never touches the shared world.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

case "${1:-}" in
  plan)
    jq -r '"seeds=\(.seeds | tojson)", "years=\(.years)"' scripts/calibration.json >>"$GITHUB_OUTPUT"
    ;;
  run)
    out="$(mktemp -d)"
    trap 'rm -rf "$out"' EXIT
    # One process for each world, all at once. A world that crashes says so in its own text.
    IFS=, read -ra seeds <<<"$SEED"
    for seed in "${seeds[@]}"; do
      node scripts/probe.ts --seeds "$seed" --years "$YEARS" --every 100 >"$out/probe-$seed.txt" 2>&1 &
    done
    wait
    cat "$out"/probe-*.txt
    grep -h '^SUMMARY' "$out"/probe-*.txt >>"$GITHUB_STEP_SUMMARY" || true
    ;;
  *)
    echo 'Use "calibrate.sh plan" or "calibrate.sh run".' >&2
    exit 2
    ;;
esac
