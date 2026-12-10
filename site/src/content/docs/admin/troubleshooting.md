---
title: Troubleshooting
description: What to check when a chart, a pen, saving or the gateway page does not behave as expected.
---

Start with two places: the **status** of the configuration on the gateway page (**Services >
PowerChart Ultra**; click FAULTED for the reason), and the **gateway log**. A failure the chart shows
with a reference has its details in the log under that reference.

## The chart

| Symptom | Check |
|---|---|
| "No PowerChart Ultra configuration named '...'" | The component's `configuration` prop names a configuration that does not exist, or is disabled. Create it under Services > PowerChart Ultra, or fix the prop. |
| A configuration name is refused, or two show as faulted | Names are matched without case: `Plant` and `plant` are the same name. Rename or delete all but one. |
| The component does not appear in the Designer's palette | The module is not running: check **Platform > System > Modules**, and restart the gateway after an install or upgrade. |
| "The gateway is busy. Try again in a moment." | A historian holds query threads with reads it never ended, or the session has too many reads waiting. See [Limits and performance](/admin/performance/#queues). |
| "A newer request replaced this one." | Normal: a newer read of the same chart took its place. |
| The range says "limited by configuration" | The configuration's Maximum Range is shorter than the range asked for. |
| A link opens with fewer pens or a shorter range, with a notice | The configuration's limits now are lower than when the link was made. |

## Pens and data

| Symptom | Check |
|---|---|
| A tag is not in the tag tree | Check **Tag Browser Roots** and **Excluded Tag Paths**. The browser hides UDT definitions under `_types_` and omits `[System]` while the roots are empty. |
| A tag shows no history | Its history is not enabled, or its historian is not in **Allowed Historians**. On a trial gateway whose trial expired, the Core historian stores nothing. |
| "No data in this range" | Nothing was stored for the pens in the range. Try a longer range. |
| Gaps where the gateway was not down | The tag stores less often than its Max Time Between Samples, or a short Periodic rate with deadband 0 says it should store more often. See [gaps](/admin/historians/#gaps). |
| No gap during an outage | The tag has neither Max Time Between Samples nor Periodic with deadband 0. Give it a Max Time Between Samples. |
| "These bars may include bad-quality values" | The range held more than 2,000,000 values for that pen, so the bars come from the historian's aggregates. Pick a shorter range or a longer period. |
| "Some periods have no bar" | The historian gave no usable aggregate for part of those periods. See the [bars reference](/reference/bars/). |
| A bound pen does not show | The binding returns rows the chart cannot read: check the [format](/integrate/bound-pens/). Rows without a readable time are skipped and counted in the side panel. |
| An export says a bound pen is not up to date | The pen's binding follows the visible range and had not caught up. Give its rows `start` and `end`, and try again. |

## Saving, sharing, notes

| Symptom | Check |
|---|---|
| Save is missing or refused | Sign in. Check **Roles That May Save**. A configuration without a database connection (status NO DATABASE) saves nothing. |
| "Saving switches this configuration to other tables" on the gateway page | A changed Database Connection or Table Prefix would hide the saved charts. Tick **Switch Chart Storage** in the same Save only if that is what you want. |
| The share dialog lists no roles | The identity provider has no user source (OpenID Connect, SAML). Type the roles. |
| Favourites say they are unavailable | The database account may not create the favourites table. Saved charts still work; grant the right, then use Test Connection. |
| The Charts tab says "Usage counts are unavailable: ..." or the configuration's status says "Open counts are unavailable: ..." | The opens table (`<prefix>chart_view`) could not be made or read: the database account may not create it, or it was dropped. Charts work without counts. Grant the right and use Test Connection; a table that is gone is made again by an open counted a minute or more later. See [Upgrading](/admin/upgrade/#the-rights-the-database-account-needs). |
| The Charts tab says counting took too long, or the gateway is reading many counts | The chart database answered slowly this time: the list shows no counts and reads them again next time. |
| After an upgrade the configuration is faulted with a missing column (`tags`, `deleted_by_key`) | The database account may not add columns. Grant `ALTER` on the chart table, or add the columns yourself, then use Test Connection. See [Upgrading](/admin/upgrade/#upgrading-to-the-version-with-tags-and-open-counts). |
| The configuration's status says opens that could not be counted were not written to, or could not be read from, `opens-lost` | The gateway may not write or read `data/config/local/com.mustrysolutions.powerchartultra/opens-lost` (a full disk, a folder its user may not write, a file damaged or edited by hand). Saved charts and counts work; every clean-up delete asks to be confirmed until the file is written again (the next open that cannot be counted writes it), or, for a file that could not be read, 91 days after the start. Free the disk or fix the folder's rights. |
| Every delete from **Not opened in 90 days** asks to be confirmed, on every chart table, for weeks | Opens were lost under a connection's name that no running configuration uses any more (a connection renamed before its table was reached again), so the gateway cannot tell which table they belong to and warns for all of them, for up to 91 days after the last such loss. Confirm the deletes, or, to clear it, stop the gateway and delete `data/config/local/com.mustrysolutions.powerchartultra/opens-lost`: that drops every open loss the gateway remembers beyond what the tables' own rows hold, so a chart opened while its opens were lost may then be listed as not opened. |
| A delete from **Not opened in 90 days** says opens are counted afresh | The opens table was wiped or made again after the list was read. Read the list again: it is offered once the table has counted 30 days. |
| A note does not show on another chart right away | The Core historian stores annotations through store and forward. Wait a moment. |
| Notes cannot be added to the historian | Check **Roles That May Add Notes**. The note is kept with the chart instead. |
| No alarm overlay | The configuration has no **Alarm Journal**, or the range is longer than 31 days. |
| A chart's own users no longer see their charts | The identity provider was renamed: charts belong to the provider's name plus the user name. |
| Perspective's login action fails on a new project | Perspective's login needs an identity provider on the project. |

## Several charts on a page

| Symptom | Check |
|---|---|
| Only one chart keeps its state in the address | Give each chart its own `urlKey`. The Designer warns on a duplicate. |
| A saved chart opens in the wrong chart | Only the first full, editable chart with a `chartUrl` owns the page path. See [Several charts on a page](/integrate/several-charts/). |
| A chart bound to a Time Range does not write its zoom back | The binding copies only From and To. Bind `range` to the Time Range's whole `value`. |

## Still stuck

Open an issue on [GitHub](https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/issues)
with the Ignition version, the module version, what you did, what you expected, and the lines of the
gateway log around the time (with the reference the chart showed). Never post passwords or customer
data.
