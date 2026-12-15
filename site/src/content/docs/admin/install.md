---
title: "Install the module"
description: "Install PowerChart Ultra on an Ignition 8.3 gateway, create a configuration and put the chart on a view."
---

:::note
Ignition 8.3.0 or a later 8.3 release and its Perspective module are required. A module install or upgrade takes effect at the next gateway start.
:::

1. Download `PowerChart-Ultra.modl` from the
   [releases](https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/releases)
   and install it under **Platform > System > Modules**. Ignition 8.3.0 or a later
   8.3 release and the Perspective module are required.

   **Ignition 2027 beta:** 8.3 builds do not load on 2027. Separate builds for the
   2027 beta are published as [prereleases](https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/releases),
   named `BETA for Ignition <version>`, with the file `PowerChart-Ultra-ignition-<version>.modl`.
   They are for testing the beta, not for production.
2. Open **Services > PowerChart Ultra** and create a
   configuration named `default`. Pick the database connection for saved charts;
   the tables are created on first use. Everything else has a sensible default.
3. In the Designer, drop **PowerChart Ultra** (palette category *Mustry
   Solutions*) on a view. To open saved charts by link, add a page
   `/trends/:chartId` for that view and bind the component's `chartId` prop to
   the view parameter `chartId` (also add a page `/trends` for new charts).

The sample project (`sample/project`) has these pages ready, plus a read-only
overview trend and a page on a restricted configuration. Each release has it as
`PowerChart-Ultra-Sample-Project-x.y.z.zip`, ready for the gateway's project
import, with the example views (`Trends`, `Timescale`, `Dashboard`, `Overview`,
`Restricted`, `Batches`, `Sync`, `SyncTile` and `TwoCharts`); the repository's
sample also has views only its end-to-end tests use (`Late`, `Limited`, `Listing`, `LongText`,
`OwnRange`, `Pair`, `Pinned`, `Switch` and `Themed`), left out of the ZIP. Copy its `Trends` view into your project to start. Its demo script
creates demo tags, users and history only on a gateway started with the
environment variable `PCU_DEMO=1`, as the dev stack is; on any other gateway it
does nothing, so no demo user with a known password appears.
