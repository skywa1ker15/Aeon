# Limits

AEON runs on what GitHub offers for free and does not pretend to be more than it is. The first part lists
GitHub's limits and what AEON does about them, the second what AEON itself cannot do.

## GitHub's limits

As stated in GitHub's documentation in December 2026, for a public repository on a free account:

| Limit | Value | What AEON does |
|---|---|---|
| Actions minutes | Free on standard runners | Eight runs a day, normally a few minutes each. A world with many people takes longer. The **Calibrate** workflow is far heavier, but it only starts by hand or from a `claude/` branch |
| Length of a job | 6 hours | The simulation stops computing after 15 minutes and carries the rest over. The commands of one submission share these 15 minutes |
| Start of schedules | May be late, and may be skipped when GitHub is busy | Runs at minute 17, away from the busy start of the hour, and makes up for lost time |
| Schedules without repository activity | Switched off after 60 days | Its data commits are activity; see [OPERATIONS.md](OPERATIONS.md#the-60-day-rule) |
| Size of the website | 1 GB | Keeps its data below 700 MB. The build warns above 900 MB |
| Website traffic | 100 GB a month (soft limit) | Compressed files, loaded as they are needed. Nothing slows or stops visitors; with very many of them GitHub may ask you to reduce traffic |
| Publishing a website | 10 minutes at most | Tries a second time if it fails |
| Size of a file | 100 MB | Splits history into blocks, and refuses to save a file above 95 MB |
| Size of a repository | 10 GB; 1 GB is recommended for Pages | Replaces the history of the data branch with one commit about every 60 commits. GitHub normally keeps the old versions all the same, so the repository may pass 10 GB after one or two years. Each run measures it and warns from 5 GB on; see [OPERATIONS.md](OPERATIONS.md#when-the-repository-grows-too-large) |
| Text of a manual workflow | 65,535 characters | A submission of god commands may have 50 commands and 64 KB |

**Private repositories:** a free account cannot publish Pages from them, and its Actions use is limited (an
allowance worth 12 US dollars a month, about 2,000 minutes). AEON's normal schedule could use that up. Use a
public repository, or a paid plan.

**GitHub's terms:** Actions is meant for building, testing, running and publishing the software in the
repository, and must not burden GitHub's servers out of proportion. Pages is not meant for running an online
business. A small job every three hours that publishes this project's own output is modest use, but GitHub
decides what it accepts and can change its limits at any time.

Sources:
[Actions limits](https://docs.github.com/en/actions/reference/limits),
[schedules](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule),
[billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions),
[Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits),
[repositories](https://docs.github.com/en/repositories/creating-and-managing-repositories/repository-limits),
[terms](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features).

## Storage

The data has three levels: normal, *watch* from 70 percent of the 700 MB budget, and *critical* from 90
percent. What is given up, in this order:

1. Automatic snapshots, which are thinned out all the time, more strongly at the higher levels.
2. Separate events for births and deaths of the distant past. The people themselves keep their records with
   both dates.
3. Events of merely local importance, after some thousands of years, sooner at the higher levels.
4. Details of ordinary people who died long ago: their traits, skills and memories. Their name, dates, family,
   home, work and cause of death stay, packed so tightly that a million of them take about 17 MB. Family trees
   therefore stay complete.
5. At the *critical* level, the archives of undone years (see
   [OPERATIONS.md](OPERATIONS.md#going-back-in-time)).
6. Only when all that is not enough and the data is over budget, whole records of ordinary people, starting with
   the oldest and never from the last 1,000 years. With as many people as a world can have and the normal pace,
   this may begin after one to two years of real time, when more than 100,000 years have been simulated.

An event that led to a notable one is never removed, however small it was, and neither is one the world still
refers to, such as the origin of a disease. Named snapshots, notable events and people who mattered (leaders,
founders, inventors and others who became known) are never removed either. The summary of each run says what was
condensed.

Named snapshots count towards the budget, and so does every extra world. If the level stays critical, delete
some of them.

## What AEON cannot do

**It is not live.** The shared world moves in steps, one every three hours or later. Between two steps the
website shows a finished state. What moves on the screen in that time is an illustration of that season.

**It is a website without a server.** Pages hands out files and nothing else. Visitors cannot talk to each
other or change the shared world. AEON keeps no record of visitors; GitHub logs their addresses for its own
security. Private worlds run on the visitor's own computer, at its speed, and are stored only in that browser.
One that is open and not saved is written there by itself about once a minute and whenever it stands still, so
that a closed page or a crash usually costs no more than the last minute.

**There is no login, on purpose.** Whatever a static page knows, every visitor can read. A password check
would run in the visitor's browser, where it can be skipped, and a key hidden in the page would be public. So
the page has no power over the shared world. The owner uses GitHub, which already knows who the owner is.

**Its people are few.** Every person is simulated one by one, so numbers stay in the thousands. Near the
population limit, 9,000 by default, crowding slows births; the limit can be raised to 20,000, which makes runs
slower. An empire in AEON may have as many people as a small town on Earth. Shares, growth rates and life
spans can be compared with real history. Total numbers cannot.

**Its planet is small and coarse.** Its radius is 1,000 to 1,400 km, about a fifth of the Earth's. A cell is
roughly 20 km wide, and a step of time is one season. Anything smaller or shorter, such as a street, a single
day or the course of a battle, is not simulated.

**What you see up close is drawn, not measured.** Settlements, their buildings, people, animals and plants
follow the saved state. Where exactly a house or a tree stands, and how someone walks between them, is chosen
by the drawing code. Seen from space, mountains and settlements are drawn larger than they are, because at
true scale they would be invisible.

**It is a model, not a forecast.** Its rules are simplified and tuned so that growth, mortality and the pace
of discovery fall within ranges known from history. It shows how such a world could develop. It proves nothing
about the real one.

**Long histories lose detail.** See [Storage](#storage).
