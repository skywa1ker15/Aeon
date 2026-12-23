# AEON architecture

AEON is one deterministic simulation engine used in three places:

| Where | What it does |
|---|---|
| GitHub Actions (`src/runner`, Node, no npm install needed) | Advances the shared world every three hours and commits it to the `world-data` branch |
| Web Worker in the visitor's browser (`src/web/worker`) | Runs a private sandbox copy: time controls, new worlds, trial god commands. Never touches the shared world |
| Tests | Same code at a smaller grid |

```
src/sim       engine. Pure TypeScript, no DOM, no Node, no clock, no Math.random
  core        rng, deterministic math, geodesic grid, people store, tables, event queue
  worldgen    planet, climate, first humans
  systems     one file per system, run in the order of PIPELINE in engine.ts
  history     event log, queries, chronicles
  god         command schema, validation, application
  persist     codec, compression, validation, file layout
src/runner    CLI used by the workflows: load, validate, advance, save atomically, publish
src/web       React interface, Three.js views, sandbox worker, audio
```

## Hard rules

1. **Determinism.** `src/sim` never uses `Math.random`, `Date`, `performance`, locale functions, or `Math.sin/cos/tan/exp/log/pow/atan2/...` (use `core/dmath.ts`; `**` with non-integer exponents is also out). Randomness comes from `ctx.rng('unique key')`, which is derived from seed, key and tick. Nothing random is saved, so save + load + run equals run. One exception is saved: `meta.detour`, a number the runner raises when some season cannot be computed. It is mixed into every draw from then on, so the world gets past that season on another course and still replays exactly.
2. **Node runs the TypeScript directly** (type stripping): imports carry the `.ts` extension, types use `import type`, and there are no enums, namespaces or constructor parameter properties.
3. **State is plain data** in `World` (see `types.ts`). No Map, Set, Date, functions or class instances except EntityTable, EventQueue, PeopleStore. The codec then saves new fields by itself. Module-level mutable state is forbidden in `src/sim` except pure caches keyed by immutable input.
4. **Every event has a cause** and, where one exists, links to earlier events through `causes`. Use `ctx.signals.hardship` to find the hazard, famine or war behind a hardship.
5. **People are real.** Population is the number of rows in the people store. Leaders, soldiers, inventors, founders, traders and priests are ids of people. Nobody appears except through `spawnPerson` or disappears except through `ctx.kill`.
6. **No fabricated values.** The interface shows state that exists. When something is unknown it says so.

## Units and scale

- 1 tick = 1 season = 0.25 year. `ctx.dt` is 0.25; convert yearly rates with `rateToChance(rate, dt)`.
- 1 unit of `food` feeds one adult for one season. Children under 6 need 0.5, under 14 need 0.75. Other goods are in "one person's typical need per season" units.
- The planet has a radius of about 1,000 to 1,400 km. A production cell is roughly 18 to 25 km across, about 40,962 cells with 25 to 45 percent land.
- A good cell feeds 15 to 40 foragers for long; with early farming 100 to 250; with industrial farming 1,000+.
- A person's `needs`, `traits`, `personality`, `skills` are 0..255. `health`, `stress`, `status` are 0..1.

## Who writes what

A system may read anything but writes only its own columns. Shared writes go through the listed function.

| State | Writer |
|---|---|
| planet elevation, seaLevel, water, river, biome normals | worldgen; environment (slow change); god |
| temp, rain, snow, moisture, vegetation, forest, soil, pollution, climate | environment. Economy, disasters and settlements may subtract forest, soil, vegetation or add pollution, farmed |
| planet.farmed | economy |
| planet.owner | `civilization.recomputeTerritory` only |
| planet.settlementAt | settlements (`newSettlement`, moves, `endSettlement`) |
| hazards | disasters (`triggerHazard`) |
| climate.record: the weather of the last year and its normals, and how full the rivers run | disasters (`observe`). `planet.river` is the normal discharge; read what a river carries now with `riverFlow` |
| species.pop, species.domesticatedTick, region.habitat, region.grazed (what wild herds take from the plants) | ecology; economy removes game through `harvestGame` |
| needs, occupation, action, goal, skills, relationships, stress, settlement.labor | behaviour (others may call `remember`, `relate`, nudge stress) |
| stock, price, produced, consumed, treasury, wealth, foodSecurity, trade, deposits, needs.food, civ.strain (the economic part of a crisis) | economy (`addStock`, `takeStock`, `sendStock` for others) |
| infection, immune, diseases, sanitation | health |
| births, ageing, spouse, health regeneration, natural death | lifecycle |
| genome, traits, ancestry | genetics (`conceive`, `express`); `spawnPerson` halves ancestry between the parents. Apart from mutation and owner commands, genes change only through who is born, who dies and who moves |
| knowledge, known, recorded, mods, tech | technology |
| settlement kind, buildings, housing, unrest, migration | settlements |
| civs, civId, territory, capital, civ.kind | civilization |
| government, leaders, laws, factions, institutions, legitimacy, civ.crisis, exile | politics (`changeGovernment`, `installLeader`, `banish` for others; read who decides with `rulerOf`, which names the regent of a child) |
| relations, treaties, civ.touch and civ.isolated (last tie to another people, and being cut off) | diplomacy (`adjustOpinion`, `signTreaty`, and `bringWord` for a spy's report) |
| wars, armies, person.army, occupierId, besiegedBy | warfare |
| cultures / languages / religions / ideologies and the matching person column | culture / language / religion / ideology |
| maps (known cells, peoples met, deposits known), expeditions, space programmes | exploration (`reveal`, `shareMap`, `noteDeposit` for others) |
| stats, eras, civ.series, settlement.series, landmarks thinning, keys pruning, removal of what ended more than 200 years ago once a table holds too much of it | chronicle |

Labour flow: behaviour chooses each person's `action` and `occupation` from needs, personality, skills, knowledge and prices, then sums skill-weighted effort into `settlement.labor[occupation]`. Economy turns labour, land, tools and `mods` into goods, feeds people and writes `needs.food`. Lifecycle and health turn unmet needs into illness, infertility and death.

## Causal chain the engine must be able to produce

drought → less `rain`/`moisture` → lower yields → `foodSecurity` below 1 → hunger, prices up, `hardship` signal → migration, unrest → tension between neighbours → raids or war → displacement → new settlements → drifting culture and language. Every arrow is a state change, and each significant step is an event whose `causes` contains the previous one.

## Calibration targets (production grid, default rates)

- Start: 1 to 8 groups, 120 to 600 people in total.
- Foragers grow slowly (0.05 to 0.3 percent a year on average) with real setbacks; farmers 0.3 to 0.9 percent. Child mortality before modern medicine is 30 to 45 percent, life expectancy at birth 28 to 38, women bear 4 to 7 children.
- Agriculture first appears somewhere between year 300 and 1,800, writing usually 800 to 3,000, industry rarely before 2,500, computing rarely before 3,500. Worlds differ widely, and some never get there.
- First polity (tribe or chiefdom) typically year 200 to 1,000; states later. Usually 3 to 25 living civs once settled.
- Population is held near `config.maxPopulation` by a documented workload governor (rising density stress and falling fertility), not by deleting people.
- Famine is regional: droughts, failed rains, pests, sieges and overcrowding starve some places while others eat. Over a long history before industrial farming hunger causes roughly 0.5 to 4 percent of all deaths. Even a drought over nearly everybody must leave most people alive.
- Struggles for power (coups, revolutions, risings, claims fought out, governments that stop working) come from lost wars, hunger, theft, new dues, unpaid soldiers and disputed successions: about 1 to 6 per 1,000 civ-years, fewest where people are fed and trust their rulers. No form of government is out of reach and none is a step toward another.
- Extinction of humanity is possible but should happen in fewer than 5 percent of default worlds.
- Speed: at least 60 simulated years per second at 3,000 people on one CI core (about 4 ms per tick), 15+ at 9,000.
- Event volume: excluding births, deaths and marriages, 1 to 8 events per simulated year on average. Use `key` to prevent repeats.
