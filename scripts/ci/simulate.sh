#!/usr/bin/env bash
# One scheduled or manual run: restore the last good state, advance it, check it, save it.
# The very first run finds no world-data branch and creates the world instead.
#
# Reads TRIGGER, YEARS, SEED, WORLD_NAME and BURN_IN from the environment; see simulate.yml.
# The runner checks their values.
set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

step() {
  local -a options=()
  local verb=Advance
  if data_is_empty; then
    verb=Create
    [[ -z "${SEED:-}" ]] || options+=(--seed "$SEED")
    [[ -z "${WORLD_NAME:-}" ]] || options+=(--name "$WORLD_NAME")
    [[ -z "${BURN_IN:-}" ]] || options+=(--burn-in "$BURN_IN")
    say 'No world exists yet. Creating one.'
    aeon init "${options[@]}" || return
  else
    [[ -z "${YEARS:-}" ]] || options+=(--years "$YEARS")
    aeon run --trigger "${TRIGGER:-manual}" "${options[@]}" || return
  fi
  check_saved
  data_save "$verb $(describe_world)"
}

run_logged with_attempts step
finish "$?" 'The world was not advanced'
