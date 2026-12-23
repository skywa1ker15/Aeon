# Setting up AEON on GitHub

This takes about ten minutes. You need a GitHub account and a **public** repository. With a private one,
GitHub Pages needs a paid plan and Actions minutes are limited; see [LIMITS.md](LIMITS.md).

## First-time setup

### 1. Put the code on the `main` branch

GitHub only runs schedules from the repository's default branch, and AEON expects that branch to be called
`main`. If the code is on another branch, merge it into `main` first. **Settings, General, Default branch**
shows which branch is the default.

### 2. Turn on GitHub Pages

**Settings, Pages, Build and deployment, Source:** choose **GitHub Actions**. There is nothing to save and no
branch to pick.

### 3. Allow the workflows to run and to write

**Settings, Actions, General:**

- Under **Actions permissions**, actions made by GitHub must be allowed. AEON uses no others.
- Under **Workflow permissions**, choose **Read and write permissions** and save. The workflows state exactly
  what each of their jobs may do, so on a personal repository they normally work without this. An organisation
  can restrict it, and then the first run fails while saving.

If the **Actions** tab shows a button to enable workflows (it does in a fork), press it.

### 4. The first world

There is nothing to press. A push to `main` starts **Advance the world**, and when the repository has no world
yet, that run creates one from a random seed. Later pushes leave the world alone. If step 1 was done before
the workflows were allowed to run, the first scheduled run creates it.

The run has three parts. **Simulate and save** creates the `world-data` branch, **Website** builds and
publishes the site, and **Report** checks whether anything went wrong. When all are green, open the run: the
address is under **Website**, and also in **Settings, Pages**. It normally looks like
`https://ACCOUNT.github.io/REPOSITORY/`.

The same push also starts the **Website** workflow on its own. It is often faster, so for a few minutes the
site may say that nothing has been published so far. That is no error.

If only **Website** failed, step 2 was probably missed. The world is already saved. Turn on Pages, then run
the **Website** workflow by hand.

**To choose the first world yourself,** delete the `world-data` branch (**Code, Branches**), then run
**Actions, Advance the world, Run workflow** with these fields:

| Field | Meaning |
|---|---|
| Seed | Any text. The same seed gives the same planet and the same first people. Empty: random |
| World name | Empty: a name is made from the seed |
| Burn-in | Years to simulate before anyone sees the world. A few hundred gives visitors some history to read. Empty: the world is shown at year 0 |
| Years | Not used for the first run |

Once a world has a history worth keeping, use the god command **Create a world** instead. It keeps the old one.

### 5. Check that it runs by itself

A run marked *Scheduled* should appear within about three hours. The first one after setup can take longer.
Nothing else needs to be done.

## Optional settings

**More than one owner.** The owner of the repository may send commands to the world and run **Advance the
world** by hand. To allow others, give
them write access, then create a variable named `AEON_ADMINS` under **Settings, Secrets and variables,
Actions, Variables** with their account names, separated by commas. If an organisation owns the repository,
this variable is required, because an organisation cannot press the button itself.

**Your own domain.** Set it under **Settings, Pages, Custom domain**. The site uses relative addresses and
works under any path.

**Branch protection.** If you protect all branches, leave out `world-data`. The workflow has to push to it,
and about every 60 commits it replaces the branch's history with a single commit.

## The workflows

| Workflow | File | Runs |
|---|---|---|
| Advance the world | `simulate.yml` | Every three hours at minute 17, and by hand for the owner and `AEON_ADMINS`. A push to `main` starts it too, but it only acts when there is no world yet |
| Owner command | `owner-command.yml` | By hand, for the owner and `AEON_ADMINS` |
| Website | `deploy.yml` | After each of the two above, when code reaches `main`, and by hand |
| Tests | `ci.yml` | For pull requests and `main`; the long test on Sundays and by hand |
| Calibrate | `calibrate.yml` | By hand, and when `scripts/calibration.json` changes on a branch named `claude/...`. For tuning the simulation: it runs the worlds listed in that file, on one machine for each group of seeds and for up to 40 minutes, and prints how they developed. It never touches the shared world |

Runs that change the world wait for each other. A command sent during a simulation is applied when the
simulation has finished. Up to 100 runs can wait. Publishing always uses the newest code on `main` and the
newest world, however long the run has waited.

**Re-run jobs** is safe: commands and years that were saved in the first try are not applied a second time.

The workflows need no passwords or keys. They use the token that GitHub creates for each run and withdraws
afterwards.

## Changing the code

Push to `main`. The site is rebuilt with the present world data, and the next scheduled run uses the new
engine. If the new engine cannot load or advance the world, the run fails and the saved world stays as it is.
To try an engine change on the real world first:

```sh
git clone --depth 1 --branch world-data https://github.com/ACCOUNT/REPOSITORY.git .data
node src/runner/cli.ts run --years 100
node src/runner/cli.ts verify
```

This works on your copy in `.data`, which is never committed with the code. The shared world only changes
through the workflows.

The version numbers of the actions used in `.github/workflows` are the major versions that were current in
December 2026. GitHub announces on the Actions page when one becomes too old.
