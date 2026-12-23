# shellcheck shell=bash
# Shared by the workflow scripts. Source it; it runs nothing by itself.
#
# The world lives on its own branch (world-data), checked out into $DATA as a separate
# repository so that nothing here can touch the source code.
#
# Settings, all optional:
#   DATA                      folder of the data checkout      (default .data)
#   DATA_REMOTE               git URL of the repository        (default this GitHub repository)
#   DATA_BRANCH               branch that holds the world      (default world-data)
#   MAX_DATA_COMMITS          fold history at this many        (default 60)
#   ATTEMPTS, RETRY_SECONDS   tries per run, base wait time    (default 3 and 20)
#   RETRY_UNTIL               no new try after this many seconds (default 3000), so that one that hangs still
#                             ends before the limit of the job
#   RUN_TIMEOUT               longest time for one runner call (default 25m)
#   CREATE_ONLY               when set, a world that exists is not even fetched
#   AEON_CLI                  the runner                       (default src/runner/cli.ts)

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATA="${DATA:-$ROOT/.data}"
DATA_REMOTE="${DATA_REMOTE:-${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}.git}"
DATA_BRANCH="${DATA_BRANCH:-world-data}"
MAX_DATA_COMMITS="${MAX_DATA_COMMITS:-60}"
ATTEMPTS="${ATTEMPTS:-3}"
RETRY_SECONDS="${RETRY_SECONDS:-20}"
RETRY_UNTIL="${RETRY_UNTIL:-3000}"
RUN_TIMEOUT="${RUN_TIMEOUT:-25m}"
CREATE_ONLY="${CREATE_ONLY:-}"
STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
AEON_CLI="${AEON_CLI:-$ROOT/src/runner/cli.ts}"

# Exit status for "asking again cannot help". The runner uses the same one for requests it refuses.
readonly REFUSED=2

say() { printf '%s\n' "$*"; }
warn() { printf '::warning::%s\n' "$*"; }
summary() { printf '%s\n' "$@" >>"${GITHUB_STEP_SUMMARY:-/dev/null}"; }

# output NAME VALUE: hands a value, possibly of several lines, to later steps and jobs.
output() {
  local mark="end-$RANDOM$RANDOM$RANDOM"
  printf '%s<<%s\n%s\n%s\n' "$1" "$mark" "$2" "$mark" >>"${GITHUB_OUTPUT:-/dev/null}"
}

# The runner writes a job summary of its own. It is held back until the result is really saved.
RUN_SUMMARY="$(mktemp)"
aeon() {
  local command="$1" status=0
  shift
  GITHUB_STEP_SUMMARY="$RUN_SUMMARY" timeout --signal=TERM --kill-after=30s "$RUN_TIMEOUT" node "$AEON_CLI" "$command" --data "$DATA" "$@" || status=$?
  case "$status" in
    124) say "Failed: \"$command\" was stopped because it did not finish within $RUN_TIMEOUT" ;;
    137) say "Failed: \"$command\" was killed, by its time limit of $RUN_TIMEOUT or for lack of memory" ;;
  esac
  return "$status"
}

data_git() { git -C "$DATA" "$@"; }

# Prints the commit the data branch points at, or nothing when the branch does not exist.
# Fails when GitHub cannot be asked: "unknown" must never be mistaken for "no world yet".
remote_head() {
  local line status=0
  line="$(data_git ls-remote --exit-code --heads origin "refs/heads/$DATA_BRANCH")" || status=$?
  case "$status" in
    0) printf '%s\n' "${line%%[[:space:]]*}" ;;
    2) ;;
    *) return 1 ;;
  esac
}

# Puts $DATA in exactly the last pushed state by starting from an empty folder every time.
# Sets BASE to the commit we start from, or to nothing when there is no world yet.
data_open() {
  BASE=''
  rm -rf "$DATA" || return 1
  git init --quiet --initial-branch="$DATA_BRANCH" "$DATA" || return 1
  data_git remote add origin "$DATA_REMOTE" || return 1
  data_git config user.name 'github-actions[bot]' || return 1
  data_git config user.email '41898282+github-actions[bot]@users.noreply.github.com' || return 1
  data_git config gc.auto 0 || return 1
  # The runner's lock and staging area start with a dot; they are never part of the saved world.
  printf '/.*\n' >>"$DATA/.git/info/exclude" || return 1
  # Reads the token from the environment each time, so it is never written to disk.
  [[ -z "${GH_TOKEN:-}" ]] || data_git config credential.helper \
    '!f() { echo username=x-access-token; echo "password=$GH_TOKEN"; }; f' || return 1

  BASE="$(remote_head)" || { say 'Could not reach the data branch.'; return 1; }
  [[ -n "$BASE" && -z "$CREATE_ONLY" ]] || return 0
  # The full list of commits, but only the files of the newest one: history can be hundreds of megabytes.
  data_git fetch --quiet --no-tags --filter=blob:none origin "$BASE" || return 1
  data_git checkout --quiet --detach "$BASE"
}

# A world is only ever created in an empty branch. Anything else is the runner's to repair or refuse.
data_is_empty() { [[ -z "$(find "$DATA" -mindepth 1 -maxdepth 1 ! -name .git -print -quit)" ]]; }

# Commits $DATA and pushes it on top of BASE. When the branch has collected MAX_DATA_COMMITS
# commits, the same files are pushed as one commit without a past, so old versions can be dropped.
data_save() {
  local message="$1" big commit count now try
  local -a push
  big="$(find "$DATA" -path "$DATA/.git" -prune -o -type f -size +95M -print -quit)"
  [[ -z "$big" ]] || { say "GitHub refuses files over 100 MB, and ${big#"$DATA/"} is close to that."; return 1; }
  data_git add --all || return 1
  if [[ -n "$BASE" ]] && data_git diff --cached --quiet; then
    say 'Nothing changed, nothing to save.'
    return 0
  fi
  data_git commit --quiet --message "$message" || return 1
  commit="$(data_git rev-parse HEAD)" || return 1
  count="$(data_git rev-list --count HEAD)" || return 1
  push=(push --quiet origin)
  if ((count >= MAX_DATA_COMMITS)); then
    commit="$(data_git commit-tree 'HEAD^{tree}' -m "$message" -m "Folds the $count commits before it. Every file is kept.")" || return 1
    push+=("--force-with-lease=refs/heads/$DATA_BRANCH:$BASE")
    say "Folding $count data commits into one."
  fi
  push+=("$commit:refs/heads/$DATA_BRANCH")

  for try in 1 2 3 4 5; do
    data_git "${push[@]}" && { say "Saved as ${commit:0:10}."; return 0; }
    if now="$(remote_head)"; then
      # A dropped connection can hide a push that did arrive.
      [[ "$now" != "$commit" ]] || { say "Saved as ${commit:0:10}."; return 0; }
      [[ "$now" == "$BASE" ]] || { say 'Someone else changed the data branch meanwhile. Starting over from their version.'; return 1; }
    fi
    say "Push $try did not go through."
    sleep $((try * RETRY_SECONDS / 4))
  done
  return 1
}

# Reads every saved file back in a separate process. The runner has already proved that the new state can be
# loaded, so damage found here lies in older files. It must be seen, but it must not stop the world.
check_saved() {
  aeon verify || {
    warn 'Some saved files are damaged. The newest state is sound. See docs/OPERATIONS.md, "Checking the data".'
    printf '%s\n' '**Some older saved files are damaged.** The log of this run lists them.' '' >>"$RUN_SUMMARY"
  }
}

# What the latest attempt printed, and in one line why it failed.
LOG="$(mktemp)"
WHY=''
# The end of it, without the markers that only mean something to GitHub.
tail_of_log() { sed -E 's/^::[a-z]+::// ; /^[[:space:]]*$/d' "$LOG" | tail -n 15; }
# The runner names the reason itself. Otherwise the last thing that was tried says most.
why_failed() {
  local reason
  reason="$(grep -E '^(Failed|Refused): ' "$LOG" | tail -n 1 | sed -E 's/^[A-Za-z]+: //')"
  [[ -n "$reason" ]] || reason="$(tail_of_log | tail -n 1)"
  printf '%s' "${reason:0:600}"
}

# Runs "$@" up to ATTEMPTS times. Every try starts by restoring the last good state. After a failure WHY holds the reason.
with_attempts() {
  local try status
  if [[ -e "$DATA" ]]; then
    echo "::error::$DATA exists already. These scripts replace the folder, so move it away or set DATA to another place." | tee "$LOG"
    return "$REFUSED"
  fi
  for ((try = 1; try <= ATTEMPTS; try++)); do
    say "::group::Attempt $try of $ATTEMPTS"
    : >"$RUN_SUMMARY"
    { data_open && "$@"; } 2>&1 | tee "$LOG"
    status="${PIPESTATUS[0]}"
    say '::endgroup::'
    ((status != 0)) || return 0
    WHY="$(why_failed)"
    ((status != REFUSED)) || return "$REFUSED"
    warn "Attempt $try of $ATTEMPTS did not finish. The saved world is unchanged."
    ((try < ATTEMPTS)) || break
    ((SECONDS < RETRY_UNTIL)) || { say 'There is no time left for another attempt.'; break; }
    sleep $((try * RETRY_SECONDS))
  done
  return 1
}

# Adds a run that failed for good to the public run log. Nothing else is kept of it.
# Reads TRIGGER_KIND (schedule, manual or command) and, if set, WORLD_ID; the active world is the default.
record_failure() {
  CREATE_ONLY=''
  data_open || return
  [[ -n "$BASE" ]] || return 0
  aeon log-failure --trigger="${TRIGGER_KIND:-manual}" --started="$STARTED_AT" --reason="$WHY" --world="${WORLD_ID:-}" || return
  data_save 'Note a failed run'
}

# "Orlan: year 1250, 3120 people", for commit messages.
describe_world() {
  local id
  id="$(jq -er '.active' "$DATA/index.json")" || return 1
  jq -r '"\(.name): year \(.tick / 4 | floor), \(.population) people"' "$DATA/worlds/$id/manifest.json"
}

# Ends a script: shows the runner's summary after a success, or the end of the log after a failure.
# A request that was turned away is the business of whoever made it. When the schedule is refused, nobody else will know.
finish() {
  local status="$1" failure="$2"
  if ((status == 0)); then
    summary "$(cat "$RUN_SUMMARY")"
  else
    summary "### $failure" '' 'The shared world is still at its last saved state. The last lines of the log:' '' "$(tail_of_log | sed 's/^/    /')"
    output reason "$(tail_of_log)"
    if ((status == REFUSED)) && [[ "${TRIGGER_KIND:-}" != schedule ]]; then
      output refused yes
    else
      record_failure || warn 'This failure could not be added to the run log on the website.'
    fi
  fi
  exit "$status"
}
