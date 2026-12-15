<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
  <img src="docs/assets/logo.svg" alt="PowerChart Ultra" width="400">
</picture>

<p>An open source trend component for Ignition 8.3 Perspective: raw historian data, script-bound and calculated pens, and saved charts you can share.</p>

<p>
  <a href="https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/actions/workflows/ci.yml"><img src="https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/releases/latest"><img src="https://img.shields.io/github/v/release/Mustry-Solutions/ignition-powerchart-ultra-module" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="License: Apache-2.0"></a>
  <img src="https://img.shields.io/badge/Ignition-8.3-orange" alt="Ignition 8.3">
  <a href="https://powerchart-ultra.mustrysolutions.com/"><img src="https://img.shields.io/badge/docs-powerchart--ultra.mustrysolutions.com-blue" alt="Documentation"></a>
</p>

<p>
  <a href="https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/releases/latest">Download</a> ·
  <a href="https://powerchart-ultra.mustrysolutions.com/">Documentation</a> ·
  <a href="https://powerchart-ultra.mustrysolutions.com/admin/sample-project/">Sample project</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<img src="docs/images/trends.png" alt="PowerChart Ultra">

</div>

## What it does

PowerChart Ultra is a trend component for Ignition 8.3 Perspective by
[Mustry Solutions](https://mustrysolutions.com). It is free: no trial, no
activation, no fee per gateway.

- **Any historian.** Tag pens read through the 8.3 tag history API, so Core,
  SQL Historian, TimescaleDB, Factry and other providers all work. Reads are
  raw: every stored value, not a resampled grid.
- **Aggregation sized to the chart.** When a pen has more points than the chart
  can show, the gateway asks for one slice per pixel with its mean, minimum and
  maximum, drawn as a line with a min/max band. Zoom in and the raw points come back.
- **One time model, one time picker**: quick ranges, From and To, a calendar,
  arrows, zoom out and Live. Live appends new values; it never re-reads the window.
- **Per-unit axes and plots**: one plot for every pen, a plot per unit or a plot
  per pen, with axes you can drag and scale.
- **Pens your way**: line, step line, area, bars, points or state lane per pen;
  limits from the tag's alarm setpoints; bars per period. Bad quality and times
  with nothing stored are shown as gaps, never as a line.
- **Bound and calculated pens**: bind data that is in no historian (a script or a
  named query), or write an expression over other pens. Conditions add Chain View
  and Capsule Time.
- **Saved charts** with tags and favourites, shared with everyone or with roles.
  The whole chart is also in the link, so an unsaved chart can be shared too.
- **Comparisons, alarms and notes**: the same pens a day, week or year earlier,
  alarm periods from an alarm journal and historian notes on the chart.
- **Dashboards**: a clean display mode, synchronised charts and a Time Range
  component that drives several charts.
- **Export** to CSV or Excel, light and dark themes, translations, and a layout
  for tablets and phones.
- **Runtime restrictions**: browse roots, allowed historians, maximum pens,
  range and export size come from a gateway configuration and are checked on the
  gateway for every request.

The [feature list](https://powerchart-ultra.mustrysolutions.com/features/) in the
manual has every detail.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/manual/assets/charts-tab.png" alt="A saved chart, shared with a role and starred, with the Charts tab"></td>
    <td width="50%"><img src="docs/manual/assets/comparison.png" alt="Flow and tank level against the day before"></td>
  </tr>
  <tr>
    <td>Saved charts, shared with a role and starred</td>
    <td>Flow and tank level against the day before</td>
  </tr>
  <tr>
    <td><img src="docs/manual/assets/dashboard.png" alt="A dashboard with a Time Range and five clean tiles"></td>
    <td><img src="docs/manual/assets/bars.png" alt="Average flow per hour over the last 24 hours"></td>
  </tr>
  <tr>
    <td>A dashboard: a Time Range above five clean tiles</td>
    <td>Bars per period: average flow per hour</td>
  </tr>
</table>

## Install

Requires Ignition 8.3.0 or a later 8.3 release, with the Perspective module.

1. Download `PowerChart-Ultra.modl` from the
   [latest release](https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/releases/latest).
2. Install it on the gateway under **Platform > System > Modules**.

8.3 builds do not load on the Ignition 2027 beta. Separate builds for the beta are
published as [prereleases](https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/releases),
for testing only. See [Install the module](https://powerchart-ultra.mustrysolutions.com/admin/install/).

## Quick start

1. On the gateway, open **Services > PowerChart Ultra** and create a configuration
   named `default`. Pick the database connection for saved charts; the tables are
   created on first use. Everything else has a sensible default.
2. In the Designer, drop **PowerChart Ultra** (palette category *Mustry Solutions*)
   on a view.
3. To open saved charts by link, add a page `/trends/:chartId` for that view and
   bind the component's `chartId` prop to the view parameter `chartId`. Add a page
   `/trends` for new charts.

Or start from the sample project: each release has
`PowerChart-Ultra-Sample-Project-x.y.z.zip` for the gateway's project import, with
these pages ready. Copy its `Trends` view into your project.

Then follow [A first chart](https://powerchart-ultra.mustrysolutions.com/first-chart/)
to add pens, pick a range and save.

## Documentation

The manual at [powerchart-ultra.mustrysolutions.com](https://powerchart-ultra.mustrysolutions.com/)
covers using the chart, integrating it and every setting. The reference topics:

| Topic | What it covers |
|---|---|
| [Gateway configuration](https://powerchart-ultra.mustrysolutions.com/admin/gateway-configuration/) | Named configurations: database, roles, historians, tag roots, limits, state colours, alarm journal, chart tables. Every setting: [Configuration settings](https://powerchart-ultra.mustrysolutions.com/reference/configuration/). |
| [Saved charts and sharing](https://powerchart-ultra.mustrysolutions.com/reference/saved-charts/) | Who owns a chart, who may open, change and share it, and how favourites work. |
| [Legend](https://powerchart-ultra.mustrysolutions.com/reference/legend/) | How the legend names, lays out and marks the pens. |
| [Editors](https://powerchart-ultra.mustrysolutions.com/reference/editors/) | Where pen settings, chart settings, calculated pens and comparisons open, and how they apply. |
| [Component props](https://powerchart-ultra.mustrysolutions.com/reference/props/) | Every prop of the chart, with types and defaults. |
| [Bars per period](https://powerchart-ultra.mustrysolutions.com/reference/bars/) | How bars are cut, read from each historian and drawn. |
| [Limits](https://powerchart-ultra.mustrysolutions.com/reference/limits/) | HiHi, Hi, Lo and LoLo per pen: from the tag, a binding or typed. |
| [Time Range component](https://powerchart-ultra.mustrysolutions.com/reference/time-range/) | One time picker for a whole dashboard, and its props. |
| [Themes and colours](https://powerchart-ultra.mustrysolutions.com/integrate/themes/) | The light and dark themes, and every colour as a CSS variable. |
| [Synchronised charts](https://powerchart-ultra.mustrysolutions.com/integrate/sync/) | Charts on one page that share hover, x-traces, zoom and pan. |
| [Bound pens](https://powerchart-ultra.mustrysolutions.com/integrate/bound-pens/) | The exact format for data that is not in a historian, with examples. |
| [Calculated pens and conditions](https://powerchart-ultra.mustrysolutions.com/reference/calculated-pens/) | The expressions, conditions, Chain View and Capsule Time. |
| [URL state](https://powerchart-ultra.mustrysolutions.com/reference/url-state/) | How a chart is kept in the address, and several charts on one page. |
| [Development](https://powerchart-ultra.mustrysolutions.com/project/development/) | Build the module, run the dev stack and the tests. |

The manual's pages are in [`docs/manual/`](docs/manual). [mustry-docs-kit](https://github.com/Mustry-Solutions/mustry-docs-kit) builds them into the site and the PDF attached to each release.

## Development

Requirements: Docker and JDK 17 (plus JDK 25 to build for the Ignition 2027 beta).
The build downloads Node.

```bash
./gradlew build          # module (.modl), Java unit tests, Jest tests
ops/setup.sh             # fresh dev stack (gateway :9188, PostgreSQL :5437)
ops/e2e.sh --fresh       # what CI runs: fresh stack, then the Playwright suite
```

[Development](https://powerchart-ultra.mustrysolutions.com/project/development/) in
the manual has the rest. Report bugs and ideas in
[issues](https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/issues),
and security problems as the [security policy](SECURITY.md) says. This project
follows a [code of conduct](CODE_OF_CONDUCT.md).

## Licence

Apache License 2.0. See [`LICENSE`](LICENSE) and [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).
