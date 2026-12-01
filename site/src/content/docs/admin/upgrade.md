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

## Configurations in Git

Configurations live under
`data/config/resources/core/com.mustrysolutions.powerchartultra/configuration/<name>/` and can be kept
in Git and deployed like any other resource. `POST /data/api/v1/scan/config` makes the gateway read
files changed on disk. A configuration whose `config.json` cannot be read shows as faulted with the
reason; one whose settings break a rule still loads, and saves nothing until it is corrected.

## The sample project

Import the new `PowerChart-Ultra-Sample-Project-x.y.z.zip` only into a gateway where you want the
sample pages. It does not touch your own projects.
