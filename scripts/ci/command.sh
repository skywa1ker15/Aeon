#!/usr/bin/env bash
# Applies one submission of god commands to the shared world: check, apply, save.
# The runner refuses the whole submission when any command in it is malformed or impossible to address, and does
# nothing when this very run has applied it before: "Re-run jobs" must not carry out the same act twice.
#
# Reads COMMANDS (JSON text), NOTE, ACTOR and GITHUB_RUN_ID (the same for every re-run) from the environment.
# Values are joined to their option with "=", so that they may start with a dash.
set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

input="$(mktemp)"
trap 'rm -f "$input"' EXIT
printf '%s' "${COMMANDS:-}" >"$input"
TRIGGER_KIND='command'
WORLD_ID="$(jq -r 'objects | .worldId | strings' "$input" 2>/dev/null)"

step() {
  aeon command --file "$input" "--by=$ACTOR" "--note=${NOTE:-}" "--request=${GITHUB_RUN_ID:-}" "--after-failure=$WHY" || return
  check_saved
  data_save "Command from $ACTOR in $(describe_world)"
}

with_attempts step
finish "$?" 'Nothing was changed'
