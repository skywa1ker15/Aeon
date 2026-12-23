#!/usr/bin/env bash
# Watches how much room the whole repository takes on GitHub, which is not the size of the world's data.
# Every run replaces the packed world, and GitHub keeps the old versions even after the data branch has been folded
# into one commit. So the repository grows by several gigabytes a year although the data itself stays small.
# Past the first limit this shows a warning, past the second it opens an issue, labelled aeon-storage.
#
# Reads GH_TOKEN and GH_REPO from the environment.
set -euo pipefail

readonly WARN_MB=5000 ISSUE_MB=8000 LIMIT_MB=10000 # GitHub recommends staying below 10 GB.
LABEL=aeon-storage

# GitHub measures it about once an hour.
kb="$(gh api "repos/$GH_REPO" --jq .size)" || { echo '::warning::GitHub did not say how large the repository is.'; exit 0; }
mb=$((kb / 1000))
text="The repository takes $mb MB on GitHub, which recommends staying below $LIMIT_MB MB."
echo "$text"
echo "$text" >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
((mb < WARN_MB)) || echo "::warning::$text See docs/OPERATIONS.md, \"When the repository grows too large\"."

[[ "$(gh api "repos/$GH_REPO" --jq .has_issues)" == true ]] || exit 0
open="$(gh issue list --label "$LABEL" --state open --limit 1 --json number --jq '.[0].number // empty')"
if ((mb < ISSUE_MB)); then
  [[ -z "$open" ]] || gh issue close "$open" --comment "The repository is down to $mb MB."
  exit 0
fi
body="$(mktemp)"
trap 'rm -f "$body"' EXIT
printf '%s\n\n%s\n' "$text" 'The world keeps running, but GitHub may ask you to shrink the repository. What to do is described in docs/OPERATIONS.md under "When the repository grows too large". This issue closes itself when there is room again.' >"$body"
if [[ -n "$open" ]]; then
  gh issue edit "$open" --body-file "$body"
else
  gh label create "$LABEL" --color FBCA04 --description 'The repository is close to the size GitHub recommends as a limit' --force
  gh issue create --title 'The repository is getting too large' --label "$LABEL" --body-file "$body"
fi
