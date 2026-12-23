# AEON

AEON simulates a small planet and the people on it, and keeps going without anyone watching. Every three hours
a GitHub Actions job moves the shared world forward, by 25 years unless its owner has changed the pace, saves
it to a branch of this repository, and republishes a website where anyone can look around in it.

Nothing in the history is written in advance. Climate drives harvests, harvests drive hunger, hunger drives
migration and war. When the site shows an event, the event carries its cause and links to the earlier events
that led to it.

## How it works

One simulation engine, written in TypeScript, runs in three places:

| Where | What it does |
|---|---|
| GitHub Actions | Advances the shared world and commits it to the `world-data` branch |
| Your browser, in a background worker | Runs a private copy, or a new world of your own. It never touches the shared world |
| The tests | Same code, smaller planet |

- **Time** moves in seasons, four to a year.
- **The planet** has about 41,000 cells of roughly 20 km. Each has its own climate, soil, vegetation, water
  and minerals.
- **People** are individuals with genes, needs, personality, skills, family and memories. The population is
  the number of these people, not an estimate. Leaders, soldiers and inventors are some of them.
- **Randomness** comes from the world's seed. With the same version of the engine, the same seed, settings and
  commands give the same history again.
- **There is no server.** The website is a set of static files. The owner acts on the shared world through a
  GitHub workflow, not through the site.

What the numbers can and cannot tell you is described in [docs/LIMITS.md](docs/LIMITS.md).

## Quick start

### Run your own shared world on GitHub

You need a public repository.

1. **Settings, Pages:** set the source to **GitHub Actions**.
2. Push this code to the `main` branch. The first push creates a random world and publishes the site.
3. Open the address shown under **Settings, Pages**.

From then on it runs by itself. [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) explains each step.

### Run it on your computer

You need Node.js 22.18 or newer.

```sh
npm ci
npm run aeon -- init --burn-in 200          # create a world in .data
npm run aeon -- publish --out public/data   # hand it to the website
npm run dev                                 # open the address it prints
```

Without the two middle steps the site has no shared world to show, but you can still create a private one
under **Worlds**.

## Commands

The runner needs Node.js only, no installed packages. The world is read from and saved to `.data` unless you
add `--data DIR`.

| `node src/runner/cli.ts ...` | What it does |
|---|---|
| `init --seed TEXT --name TEXT --burn-in YEARS` | Creates a world. All options may be left out |
| `run` or `run --years 100` | Brings the world up to the present, or adds that many years |
| `status` | Shows what is saved |
| `verify` or `verify --deep` | Checks the saved files |
| `snapshot --name TEXT` | Keeps the present state |
| `restore --snapshot NAME` | Returns to a snapshot, by name, file or year |
| `command --file FILE` | Applies god commands from a file |
| `export --out FILE` and `import --file FILE` | One file with the world and its history |
| `publish --out DIR` | Copies what the website reads |
| `compact` | Condenses old history now |

`--help` lists every option. The other scripts:

| Command | What it does |
|---|---|
| `npm run dev` | Website with live reload |
| `npm run build` | Type check and production build into `dist` |
| `node scripts/probe.ts --seeds a,b --years 1000` | Runs worlds without saving and prints how they develop |

## Structure

```
src/sim             the engine: no browser, no Node, no clock
src/runner          loads, advances, checks and saves worlds (used by the workflows)
src/web             the website: React, Three.js and the private simulation worker
scripts/ci          shell scripts behind the workflows
.github/workflows   schedule, owner commands, website, tests
tests               unit, integration, long and browser tests
docs                see below
```

| Document | For |
|---|---|
| [DEPLOYMENT](docs/DEPLOYMENT.md) | Setting it up for the first time |
| [OPERATIONS](docs/OPERATIONS.md) | Speed, failures, restoring, backups |
| [GOD_MODE](docs/GOD_MODE.md) | Changing the shared world as its owner |
| [LIMITS](docs/LIMITS.md) | Free limits, and what AEON cannot do |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | Rules for changing the code |

## Testing

```sh
npm test                 # unit and integration tests
npm run test:long        # thousands of simulated years, slow
npm run test:e2e         # browser tests; build first, and run "npx playwright install chromium" once
```

GitHub runs the type check, all tests but the long one, and the build for every pull request and every push to
`main`, and the long test once a week. The browser tests open the built site with a small real world in it and
check that it only reads. A push to `main` is published only after the unit and integration tests have passed.
