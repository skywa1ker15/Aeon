# Running AEON

AEON is meant to be left alone. This page is for the times when you want to change something, or when
something has gone wrong.

## Where to look

- **The website**, under **Worlds**: snapshots, the runs of this world, failed ones included, and how much
  storage it uses.
- **Actions, Advance the world:** every run, with a summary of the years, events, births, deaths, time and
  storage.
- **Issues:** when a run has failed for good, one issue labelled `aeon-failure` says so. It is rewritten while
  the trouble lasts and closes itself when a run works again.
- **On your computer:** clone the data as shown under [Backups](#backups) and run `node src/runner/cli.ts
  status`.

## Speed

A scheduled run comes every three hours, eight times a day. Each one adds the number of years set in the
world:

| Years per run | Years per real day | Years per real month |
|---|---|---|
| 1 | 8 | 240 |
| 25 (the setting of a new world) | 200 | 6,000 |
| 100 | 800 | 24,000 |
| 400 (the maximum) | 3,200 | 96,000 |

**To change the pace,** send the god command **Change the pace of time** (see [GOD_MODE.md](GOD_MODE.md)).

**To add years once,** run **Advance the world** by hand and fill in **Years**, at most 400. They come on top of
the normal pace and are listed among your interventions. Without a number, a run by hand only adds the time that
has passed since the last one. Only the owner and `AEON_ADMINS` can do this.

**The pace follows the clock, not the number of runs.** If GitHub starts a run late or skips one, the next run
simulates the missing years. One run adds at most 400 years and computes for at most 15 minutes. What does not
fit is carried over to the next runs, so after a long pause the world catches up over several runs.

You can change the schedule itself in `.github/workflows/simulate.yml`. The world does not get faster by
running more often; the steps only get smaller. The website will still expect a run every three hours.

**To pause,** open **Actions, Advance the world**, press the **...** button and choose **Disable workflow**.
The clock keeps counting: after you enable it again, the world makes up for the pause.

## When a run fails

Before anything is saved, the runner checks that the world is consistent and that the new files can be read
back. If a step fails, everything it did is thrown away and the run starts again from the last saved state, up
to three times. A failure therefore never damages the saved world. The website keeps showing the last good
state.

If all three attempts fail, look at the issue or at the last lines of the run:

| What it says | What it means and what to do |
|---|---|
| `Could not reach the data branch` | GitHub had a problem. The next run will most likely work |
| `Push 5 did not go through` | The same, or saving is not allowed. Check step 3 of [DEPLOYMENT.md](DEPLOYMENT.md) and that no protection rule covers `world-data` |
| `The world failed its consistency check` | An error in the simulation that the runner could not get past. The message names it. See below |
| `was stopped because it did not finish within 25m` | The simulation hangs or has become far too slow. The run log shows how long earlier runs took |
| `was saved by engine ... but this engine reads schemas up to ...` | The code on `main` is older than the world. Bring back the newer code |
| `Cannot find module`, or an error with file names and line numbers | A mistake in the code. Undo the last change on `main`, or fix it |
| Only **Website** failed | The world is fine. Check that Pages is on (**Settings, Pages**, source **GitHub Actions**) and run the **Website** workflow |

**If the simulation itself fails,** trying again would not help, because the same years are always simulated the
same way. So the runner goes back to the last season that was sound and lets chance take another course from
there. If that fails too, it starts the new course further back. The run then goes on. A warning in the run and a
line in the run log on the website say which year it was and what went wrong, so that the error can be fixed in
the code. The new course is saved with the world, which therefore still replays exactly.

When no other course helps, the world is saved just before that season, and the next runs fail. Then the code has
to be fixed. Until that is done you can send a god command that changes something in the world.

GitHub also sends an email about failed scheduled runs, by default to the person who last changed the
schedule.

A run that failed in all attempts is added to the run log on the website, with the reason. Nothing else is saved
from it. When only the first or second attempt failed, the run that worked mentions it. If GitHub could not be
reached at all, the failure is only on the Actions page and in the issue.

A run that you cancel yourself is not reported as a failure.

## Going back in time

There are three kinds of snapshots:

- **Automatic** ones are taken as the world advances. Recent ones lie close together, old ones far apart,
  because the runner thins them out.
- **Named** ones are made by you and kept until you delete them. The first moment of a world is always one of
  them.
- **Backups** are made before a destructive command and before each return to a snapshot. The newest six are
  kept.

To look at one, open it under **Worlds, Snapshots** on the website. That changes nothing.

To return the shared world to one, send the god command **Go back to a snapshot** with its name, its file
name, or a year such as `1200`, which picks the newest snapshot at or before that year. The years after it are
undone and will be simulated anew. Their history no longer shows on the site; it is kept under `archive` on
the `world-data` branch. The state you left becomes a backup, so you can return to it as well.

Chance in AEON depends only on the seed and the date. A world that goes back may therefore live through much
the same years again. If you want a different course, change something as well, for example with another
command in the same submission.

**If you need a state for which there is no snapshot,** the `world-data` branch still has the state after each
of the last runs, up to about 60 of them. In a clone of the data (see below), without `--depth 1`:

```sh
git log --oneline                          # find the commit you want
git restore --source COMMIT --staged --worktree .
git commit -m "Return to an earlier state"
git push
```

If a run is saving at the same moment, one of the two pushes is refused and nothing is lost. Try again. The
world's clock goes back too, so the next runs simulate the missing time once more.

## Backups

AEON keeps its own copies: the previous state, the snapshots, and the recent commits. All of them live in the
same repository, so they do not help if the repository itself is deleted. For that, keep a copy elsewhere now
and then:

```sh
git clone --depth 1 --branch world-data https://github.com/ACCOUNT/REPOSITORY.git aeon-backup
```

From a folder with the code you can also write everything about the active world into one file:

```sh
node src/runner/cli.ts export --data ../aeon-backup --out my-world.aeon.gz
```

The website can export the open world too (**Worlds, Private worlds, Export the open world**). That file holds
the complete world with its whole recorded history and the records of its dead; what the page has not read yet
is loaded first. Files that cannot be loaded are named, with a button to try again. A history too long for one
file in a browser loses its oldest records, which are named too; the command above has no such limit.

**To restore a clone** into a repository that has lost its data, or whose data you want to replace:

```sh
cd aeon-backup
git checkout --orphan restored
git commit -m "Restored from a backup"
git push --force https://github.com/ACCOUNT/REPOSITORY.git HEAD:world-data
```

`--force` overwrites whatever world the branch holds at that moment.

**To restore an exported file,** import it into a clone of the data, then commit and push the clone:

```sh
node src/runner/cli.ts import --data ../aeon-backup --file my-world.aeon.gz --activate
```

Worlds that visitors save in their browser exist only there. AEON has no copy of them.

## Checking the data

```sh
node src/runner/cli.ts verify --data ../aeon-backup           # newest files
node src/runner/cli.ts verify --data ../aeon-backup --deep    # every snapshot and all history
```

Each run does the first check as well. If it finds damage in older files, the run is saved but carries a
warning, because the newest state has already been proved sound. A damaged snapshot can be removed with the
god command **Delete a snapshot**.

If the newest state itself is damaged, for example after a manual edit, the runner continues from the previous
state or the newest intact snapshot, simulates the lost years again and reports it in the summary of the run.

## Storage

The world's data has a budget of 700 MB. The runner condenses old history to stay inside it; what goes first
is described in [LIMITS.md](LIMITS.md#storage). The present level is shown on the website and in the summary
of each run. To condense at once, in a clone of the data: `node src/runner/cli.ts compact --data
../aeon-backup`, then commit and push.

The `world-data` branch gets one commit per run. After about 60 commits the workflow replaces them with a
single one that has the same files.

## When the repository grows too large

The size of the world's data and the size of the repository are different things. Every run saves a newly packed
world, between 1 and 6 MB depending on the number of people. The old versions leave the branch, but GitHub
normally keeps them on its servers. A repository can therefore grow by 5 to 17 GB a year, while GitHub recommends
staying below 10 GB.

Every run shows the present size in its summary. From 5 GB on it adds a warning, and from 8 GB on it opens an
issue labelled `aeon-storage`, which closes itself when there is room again. The world keeps running meanwhile.
There are two ways to make room:

- Ask [GitHub Support](https://support.github.com) to run garbage collection on the repository. Nothing else
  changes.
- Move to a new repository. Clone the data and put it into the empty repository, both as shown under
  [Backups](#backups); only the newest version of each file goes along. After that push the code to `main` and
  set the repository up as described in [DEPLOYMENT.md](DEPLOYMENT.md). The order matters: a push of the code to
  a repository without data creates a new world.

## Starting over

To begin a new world and keep the old one, use the god commands **Create a world** and **Choose the active
world**. Only the active world advances.

To erase everything, delete the `world-data` branch (**Code, Branches**). The next run, or the next push to
`main`, creates a new random world. This cannot be undone, so make a backup first.

## The 60-day rule

In public repositories GitHub switches off schedules after 60 days without activity in the repository. AEON
commits new data several times a day, which is activity, so this should not happen while it works. It can
happen after a long outage or pause. GitHub does not list exactly what it counts, so if the world has stopped
without a failed run, look at **Actions, Advance the world**: a notice there has a button to enable it again.
