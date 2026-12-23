#!/usr/bin/env bash
# Applies one submission of god commands to the shared world: check, apply, save.
# The runner refuses the whole submission when any command in it is malformed or impossible to address.
#
# Reads COMMANDS (JSON text), NOTE and ACTOR from the environment.
set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

input="$(mktemp)"
trap 'rm -f "$input"' EXIT
printf '%s' "${COMMANDS:-}" >"$input"

step() {
  aeon command --file "$input" --by "$ACTOR" --note "${NOTE:-}" || return
  check_saved
  data_save "Command from $ACTOR in $(describe_world)"
}

run_logged with_attempts step
finish "$?" 'Nothing was changed'
