---
title: The sample project
description: The Perspective project that ships with each release, with trend pages ready to copy.
---

Each release has a sample project, `PowerChart-Ultra-Sample-Project-x.y.z.zip`, ready for the
gateway's project import. Its source is
[`sample/project`](https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/tree/main/sample/project)
in the repository. Copy its **Trends** view into your own project to start.

## Pages

| Page | Shows |
|---|---|
| `/trends` and `/trends/:chartId` | The full chart, with saved charts opened by link. The view to copy. |
| `/overview` | A read-only trend (`readOnly: true`) for an overview screen. |
| `/restricted` | A chart on the `restricted` configuration: Line 1 only, 3 pens, 7 days. |
| `/timescale` | Tags stored by the Mustry TimescaleDB historian, on the `timescale` configuration. |
| `/dashboard` | A Time Range component above five clean dashboard tiles. |
| `/batches` | Comparisons with the starts of earlier batches, from the `compareTo` prop. |
| `/sync` | Synchronised charts and an embedded tile in one sync group, under a Time Range. |
| `/dark` | The trend page in the dark theme: its `theme` is bound to the session's, and the page switches the session to Perspective's dark theme while it is open. |
| `/twocharts` | Two charts with the same `urlKey`, to show what happens. |
| `/pair` | Two editable charts, each with its own `urlKey`, on one saved chart's page. |
| `/pinned` | A dashboard tile beside a saved chart's page. |
| `/limited` | A chart bound to a Time Range longer than its configuration allows. |
| `/switch` | A chart whose configuration two buttons switch. |

![The sample project's dashboard page](../../../assets/dashboard.png)

## The Trends view

The Trends view holds one PowerChart Ultra component with:

- `configuration`: `default`;
- `chartId` bound to the view parameter `chartId`, which the page `/trends/:chartId` fills;
- `chartUrl` `/trends/{chartId}` and `newChartUrl` `/trends`;
- `initial` with two pens, 8 hours, live;
- `boundPens` and `annotations` bound to `this.props.output` with script transforms, for the lab pens
  and batch notes (see [Bound pens](/integrate/bound-pens/)).

The view also has a list of quick ranges with shifts ("Early shift today") and a production day.

## Demo data

The sample project's gateway script creates demo tags, users and 30 days of history only on a
gateway started with the environment variable `PCU_DEMO=1`, as the development stack is. On any other
gateway it does nothing, so no demo user with a known password appears.

On a demo gateway:

- tags under `[default]PowerChartDemo` (Line 1 and Line 2 flow, pressure, temperature, mode and pump,
  Line 1's flow set point, and a buffer tank level with four alarms), stored by the Core historian;
  the analog tags on deadband style Auto, the set point on Discrete, so it starts as a step line;
- users `alice` (Operator), `bob` (Engineer) and `carol` (Engineer, Lead), password
  `Trend-Demo-2026`;
- a few notes, stored with `system.historian.storeAnnotations`;
- configurations `default`, `restricted` and `timescale`.

See [Development](/project/development/) to run the stack yourself.

## Projects of your own

The sample project hides Perspective's app bar toggle (session property `appBar.togglePosition` set
to `hidden`), because it floats over the bottom right of the page and covered buttons on a phone. A
project that keeps it still works: the component lifts its editors' buttons clear of it.
