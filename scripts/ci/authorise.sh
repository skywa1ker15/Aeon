#!/usr/bin/env bash
# Decides whether the person who started this run may act on the world.
#
# GitHub already limits "Run workflow" to people with write access. This narrows it to the
# repository owner and the accounts named in the repository variable AEON_ADMINS (separated by
# commas or spaces). Both the original starter and whoever pressed "Re-run" must qualify.
#
# Reads ACTOR, TRIGGERING_ACTOR, OWNER and ADMINS from the environment. Sets the output "refused" when it says no.
set -euo pipefail

allowed=" $(tr ',;\n\t' '    ' <<<"$OWNER ${ADMINS:-}" | tr '[:upper:]' '[:lower:]') "
for person in "$ACTOR" "$TRIGGERING_ACTOR"; do
  if [[ -z "$person" || "$allowed" != *" ${person,,} "* ]]; then
    echo 'refused=yes' >>"${GITHUB_OUTPUT:-/dev/null}"
    echo "::error::${person:-An unknown account} is neither the repository owner nor listed in the repository variable AEON_ADMINS."
    exit 1
  fi
done
echo "Accepted from $ACTOR."
