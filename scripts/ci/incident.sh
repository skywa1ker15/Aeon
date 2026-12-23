#!/usr/bin/env bash
# Keeps one issue, labelled aeon-failure, that says whether the shared world is stuck.
# Opened when a run fails after all its attempts, rewritten (not commented on) while it keeps
# failing, closed by the first run that works.
#
# Reads from the environment:
#   WORLD_RESULT, SITE_RESULT   success, failure, cancelled or skipped: how the two jobs ended. Only a person cancels:
#                               steps that hang are ended by their own time limit, and that is a failure
#   REASON                      last lines of the failing job
#   RUN_URL, GH_TOKEN, GH_REPO  the run, and access for the gh command
set -euo pipefail

LABEL=aeon-failure
now="$(date -u '+%Y-%m-%d %H:%M UTC')"

if [[ "$(gh api "repos/$GH_REPO" --jq .has_issues)" != true ]]; then
  echo '::notice::Issues are switched off in this repository, so failures are only shown on the Actions page.'
  exit 0
fi
open="$(gh issue list --label "$LABEL" --state open --limit 1 --json number --jq '.[0].number // empty')"

if [[ "$WORLD_RESULT" == success && "$SITE_RESULT" == success ]]; then
  [[ -n "$open" ]] || exit 0
  gh issue close "$open" --comment "Working again since $now: $RUN_URL"
  exit 0
fi
[[ "$WORLD_RESULT" == failure || "$SITE_RESULT" == failure ]] || exit 0

if [[ "$WORLD_RESULT" == failure ]]; then
  title='The world could not be advanced'
  effect='The world stays at its last saved state and the website keeps showing it. The next run measures the time that has passed and catches up, up to its yearly limit per run.'
else
  title='The website could not be updated'
  effect='The world itself was advanced and saved. Only the website still shows an older state.'
fi

first="$now" count=1
if [[ -n "$open" ]]; then
  old="$(gh issue view "$open" --json body --jq .body)"
  first="$(sed -n 's/^- First failure: //p' <<<"$old" | head -n 1)"
  first="${first:-$now}"
  before="$(sed -n 's/^- Failed runs in a row: \([0-9][0-9]*\).*/\1/p' <<<"$old" | head -n 1)"
  count=$((${before:-0} + 1))
fi

body="$(mktemp)"
trap 'rm -f "$body"' EXIT
{
  printf '%s\n\n' "$effect"
  printf -- '- First failure: %s\n- Latest failure: %s\n- Failed runs in a row: %s\n- Latest run: %s\n' "$first" "$now" "$count" "$RUN_URL"
  printf '\nLast lines of the log:\n\n'
  while IFS= read -r line; do printf '    %s\n' "$line"; done <<<"${REASON:-No output was captured. Open the run for the full log.}"
  printf '\nWhat to do is described in docs/OPERATIONS.md under "When a run fails". This issue closes itself when a run works again.\n'
} >"$body"

if [[ -n "$open" ]]; then
  gh issue edit "$open" --title "$title" --body-file "$body"
else
  gh label create "$LABEL" --color B60205 --description 'An automatic AEON run failed after all attempts' --force
  gh issue create --title "$title" --label "$LABEL" --body-file "$body"
fi
