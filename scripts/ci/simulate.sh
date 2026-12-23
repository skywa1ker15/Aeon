#!/usr/bin/env bash
# One run of "Advance the world": restore the last good state, advance it, check it, save it.
# The very first run finds no world-data branch and creates the world instead. A push to main does only that:
# it gives a new repository its world, and leaves one that has a world alone.
#
# Reads TRIGGER (the GitHub event), ACTOR, YEARS, SEED, WORLD_NAME and BURN_IN from the environment; see simulate.yml.
# The runner checks their values. Values are joined to their option with "=", so that they may start with a dash.
set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

TRIGGER_KIND=manual
[[ "${TRIGGER:-}" != schedule ]] || TRIGGER_KIND=schedule
[[ "${TRIGGER:-}" != push ]] || CREATE_ONLY=yes

step() {
  local -a options=()
  local verb=Advance
  if [[ -n "$CREATE_ONLY" && -n "$BASE" ]]; then
    say 'There is a world already, and a push does not move it.'
    output idle yes
    return 0
  fi
  if data_is_empty; then
    verb=Create
    [[ -z "${SEED:-}" ]] || options+=("--seed=$SEED")
    [[ -z "${WORLD_NAME:-}" ]] || options+=("--name=$WORLD_NAME")
    [[ -z "${BURN_IN:-}" ]] || options+=("--burn-in=$BURN_IN")
    say 'No world exists yet. Creating one.'
    aeon init "${options[@]}" || return
  else
    [[ -z "${YEARS:-}" ]] || options+=("--years=$YEARS" "--by=${ACTOR:-owner}" "--request=${GITHUB_RUN_ID:-}")
    [[ -z "$WHY" ]] || options+=("--after-failure=$WHY")
    aeon run "--trigger=$TRIGGER_KIND" "${options[@]}" || return
  fi
  check_saved
  data_save "$verb $(describe_world)"
}

with_attempts step
finish "$?" 'The world was not advanced'
