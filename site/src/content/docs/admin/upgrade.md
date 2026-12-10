---
title: Upgrading
description: Install a new version of the module without losing saved charts or configurations.
---

## Install the new version

1. Download the new `PowerChart-Ultra.modl` from the
   [releases](https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/releases).
2. Install it under **Platform > System > Modules**, over the installed version.
3. Restart the gateway. On Ignition 8.3 a module install or upgrade takes effect only at the next
   gateway start; until then the running module stays as it was and the page says "Gateway Restart
   Required".

Read the **Upgrade notes** at the top of each version in the [changelog](/project/changelog/) first.

## What an upgrade keeps

- **Saved charts.** Columns are only ever added (through Ignition's `DBTableSchema`), never dropped.
  Deleted charts stay as tombstones, so their links and stars still say "deleted".
- **Favourites.** The favourites table is created on the first start of a version that has them;
  existing charts are untouched. If the database account may not create it, saved charts keep working
  and the configuration's status says why.
- **Configurations.** They are ordinary 8.3 config resources and are kept as they are. A description
  that an earlier version kept as an attribute moves to the resource's own description on start.
- **Links.** The chart state in a link carries a version, so links from older versions keep opening. A
  link from a newer version says so instead of guessing.
- **The licence.** The module's EULA text does not change between versions, so Ignition does not ask
  for it again.

## Upgrading to the version with tags and open counts

The first version with chart tags, open counts and **Recently deleted** changes each configuration's
chart tables when its tables are first checked after the restart. That may be as the gateway starts,
for every enabled configuration (its status and its charts check its tables), not only at its first
use or its Test Connection, so grant the database account its rights before the upgrade:

- **The chart table** (`<prefix>chart`) gets two columns: `tags` (a chart's tags; a chart saved
  before shows its folder as its one tag) and `deleted_by_key` (who deleted a chart, for Recently
  deleted). It also gets the index `<prefix>chart_del` on `(deleted_at)`, except on SQLite, where no
  index is added to a table that exists already and the log says once that it is missing (a chart table
  made new gets it with the table).
- **A new table** `<prefix>chart_view` counts the opens of saved charts, made with its indexes
  `<prefix>view_day` and `<prefix>view_days`, on SQLite too. Counting starts with the first open
  counted after the upgrade, or the first chart list that reads the counts and writes that start,
  whichever comes first (not when the table is made), and the clean-up list of charts nobody opens is
  offered 30 days after that.
- **Two files** under `data/config/local/com.mustrysolutions.powerchartultra/` on the gateway,
  readable by the gateway's own user only (permissions 600, or an access list of that user alone):
  `viewer-key`, the key that turns a person into a keyed code in the opens table, and `opens-lost`,
  the opens that could not be counted, by the id their table holds (never a database URL or
  password). Neither is in the chart database. Back them up with the gateway's data folder; without
  `viewer-key` the people are counted afresh, the opens stay. On a redundant pair each gateway has its
  own.

Nothing is dropped or rewritten: a chart saved before keeps its folder until it is saved with tags.
Charts deleted under the version before in the last 30 days show under **Recently deleted** and can
be restored (that version kept the whole row), with the stars they still had: that version took the
deleting user's own star off, and that one does not come back. Who deleted them was not kept, so
their owner reads "you or an admin".

## The rights the database account needs

The account of the configuration's database connection needs, on its tables:

- `SELECT`, `INSERT`, `UPDATE` and `DELETE` (old opens are deleted once a day after 400 days);
- `CREATE TABLE` while a table is missing (the chart, owner, favourite and opens tables);
- `ALTER TABLE` while a column is missing (after an upgrade);
- `CREATE INDEX` while an index is missing.

Without `CREATE TABLE` or `CREATE INDEX` the charts keep working where they can: a missing favourites
or opens table leaves favourites or open counts unavailable with why, and a missing index is logged
and the list works without it. Without `ALTER TABLE` a column that cannot be added stops the
configuration with the database's reason on the gateway page, and its saved charts do not load. Grant the right, or make the table, column or index yourself, then use Test
Connection.

## Configurations in Git

Configurations live under
`data/config/resources/core/com.mustrysolutions.powerchartultra/configuration/<name>/` and can be kept
in Git and deployed like any other resource. `POST /data/api/v1/scan/config` makes the gateway read
files changed on disk. A configuration whose `config.json` cannot be read shows as faulted with the
reason; one whose settings break a rule still loads, and saves nothing until it is corrected.

## The sample project

Import the new `PowerChart-Ultra-Sample-Project-x.y.z.zip` only into a gateway where you want the
sample pages. It does not touch your own projects.
