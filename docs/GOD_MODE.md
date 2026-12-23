# God mode

The owner of the repository can step into the shared world: make rain, start a war, heal a village, change
gravity, turn back time. Every such act is a command. This page explains how to send commands and what happens
to them.

Anyone can try the same powers on a private copy in their own browser. That needs no permission and changes
nothing for anybody else.

## Sending commands to the shared world

1. Open the website and choose **God mode**.
2. Pick a power, fill in its form and add it to the list. A submission can hold up to 50 commands. They are
   carried out in the order of the list.
3. Press **Try on a private copy** to see what the list does, and let the copy live on for some years if you
   like. The shared world will not follow exactly the same course, because it has moved on by the time your
   commands arrive.
4. Write a reason if you want one, and press **Copy commands**.
5. Press **Open owner workflow**, or go to **Actions, Owner command** in the repository. Press **Run
   workflow**, paste the text into the first field, and start it.
6. When the run is green, the world is changed and the site is updated. The summary of the run lists every
   command and its result.

If a simulation is running, your command waits until it is finished.

### Who may do this

GitHub offers **Run workflow** only to people with write access to the repository. The workflow then accepts
only the owner and the accounts named in the variable `AEON_ADMINS` (see
[DEPLOYMENT.md](DEPLOYMENT.md#optional-settings)). Keep in mind that somebody with write access could also
change the workflow itself. Give write access only to people you trust.

### What is public

In a public repository, anyone can read the runs. Your account name, the commands and the reason are visible
there and in the record on the website under **God mode, Past interventions**. Do not write anything private
into them.

## What happens to a command

- **It is checked first.** Unknown commands, values out of range, and people or places that no longer exist
  are refused. One mistake refuses the whole submission, and nothing is changed.
- **It really happens.** A command changes the state that the simulation works with, and the consequences
  follow by the normal rules. A created person can fall ill. A war you start can be lost.
- **It is recorded.** Every command becomes an event in the world's history, and what it causes points back to
  it. It is also written to a permanent log with your name, the time and the result.
- **It may turn out to be impossible.** If a command passes the check but cannot be carried out when its turn
  comes, it is undone and reported as *Not done*. The other commands still count.
- **There is a way back.** Before the first destructive command of a submission a backup is made. Use **Go
  back to a snapshot** to return to it. The six newest backups are kept.

If you go back to a snapshot and do something else in the same submission, the commands are checked against
the world as it is now, before the return. A person or place that did not exist yet at that earlier time leads
to *Not done*.

## The powers

The website shows a description, the fields and the allowed values for each. Destructive ones are marked
there.

| Group | Powers |
|---|---|
| People | Create people, Create one person, End a life, Destroy part of a population, Set a settlement's population, Heal a person, Heal a settlement, Change a person's age, Change a person's health, Change a person's personality, Change a person's skill, Change a person's fame, Alter a person's genes, Alter the genes of a settlement |
| Civilizations | Create a settlement, Create a civilization, Create a civilization of new people, Destroy a civilization, Transfer territory, Appoint a leader, Change a government, Start a war, Impose peace, Form an alliance, Provoke a revolution, Found a religion, Begin a golden age, Cause a famine |
| Technology | Grant a technology, Remove a technology |
| Climate | Change the weather of a region, Set carbon dioxide, Shift the global temperature, Change global rainfall, Change the sunlight, Change climate sensitivity |
| Disasters | Cause a drought, Cause a flood, Start a wildfire, Raise a storm, Send a hurricane, Make a volcano erupt, Cause an earthquake, Bring a heatwave, Bring extreme cold, Raise a tsunami, Send locusts, Spread a crop blight |
| Resources | Add a mineral deposit, Remove a mineral deposit, Give goods, Take goods away, Change the state of the land |
| Life | Create a species, Multiply or thin a species, Remove a species |
| Disease | Create a disease, Spread a known disease, Eradicate a disease |
| Terrain | Raise or lower land, Create mountains, Create a river, Create a lake, Raise or lower the sea |
| Rules | Change gravity, Change the axial tilt, Change photosynthesis, Change geological activity, Change how often things happen, Change the pace of time, Change the population limit, Restore the original rules |
| Time | Advance time, Save a snapshot, Go back to a snapshot, Delete a snapshot |
| Worlds | Create a world, Duplicate a world, Choose the active world, Archive a world, Rename a world |

The groups **Time** and **Worlds** act on saved files, so they work only on the shared world. A private copy
skips them. In your browser you can use the time controls, private worlds and local saves instead.

Some of them need a word of explanation:

- **Change the pace of time** sets how many years pass in each scheduled run. See
  [OPERATIONS.md](OPERATIONS.md#speed).
- **Advance time** adds up to 400 years at once, on top of the normal pace.
- **Go back to a snapshot** accepts the name of a snapshot, its file name, or a year. See
  [OPERATIONS.md](OPERATIONS.md#going-back-in-time).
- **Create a world** adds a world beside the present one. Only the active world advances. Every world uses
  part of the same storage budget.
- **Archive a world** marks it as finished. Its data stays.

## Writing a submission by hand

The website is the easier way, because it knows the ids of people and places. The format is simple, though:

```json
{
  "v": 1,
  "worldId": "WORLD-ID",
  "note": "A gentler start",
  "commands": [
    { "kind": "save_snapshot", "params": { "label": "Before the change" } },
    { "kind": "set_years_per_cycle", "params": { "value": 40 } },
    { "kind": "set_rate", "params": { "rate": "hazards", "value": 0.5 } }
  ]
}
```

`worldId` is the id of the world the commands are for, shown on the website under **Worlds**. A submission may
be up to 64 KB and the note up to 500 characters. If you fill in the note field of the workflow, it replaces
the one in the text.

Return to the year 1200, or the newest snapshot before it, and make rain a little scarcer from there on:

```json
{
  "v": 1,
  "worldId": "WORLD-ID",
  "commands": [
    { "kind": "restore_snapshot", "params": { "snapshot": "1200" } },
    { "kind": "set_rainfall", "params": { "value": 0.9 } }
  ]
}
```

To try a submission on your computer, clone the data as described in [OPERATIONS.md](OPERATIONS.md#backups)
and run:

```sh
node src/runner/cli.ts command --data ../aeon-backup --file commands.json
```

The names of all commands and their fields are defined in `src/sim/god`.
