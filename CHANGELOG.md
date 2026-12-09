# Changelog

All notable changes to PowerChart Ultra. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow semver.

## [Unreleased]

## [1.2.2] - 2026-12-09

### Added

- **Hide tags without history per chart.** The component's `hideTagsWithoutHistory` prop sets
  for one chart whether its tag browser and search leave out tags that store no history, so one
  view can list realtime tags while another lists only tags with history. `true` or `false`
  overrides the configuration's Hide Tags Without History either way; any other value, such as
  `null` (the default, and what a view from before has), follows it. Only what is listed changes:
  the browse roots, excluded paths and allowed historians still decide what a chart may show and
  read. The gateway reads the prop as it reads `configuration`, so a write from the browser is
  ignored.

## [1.2.1] - 2026-12-09

### Added

- **A dark theme.** Set `theme` to `dark` on a chart or a Time Range component for the dark
  theme; `light` stays the default, so existing views look as before. Bind it to the session's
  Perspective theme to follow it.
- **Every colour is a CSS variable.** The toolbar, panels, menus, editors, time picker and the
  chart itself (grid, axes, limits, alarms, notes, step lanes) take their colours from `--pcu-*`
  variables. Set one in the component's `style` or in a stylesheet and it wins over the theme's
  value, on the chart too. Ten main colours cover most changes; the hover, soft, line and text
  shades of the accent, critical and warning colours are mixed from them, so setting
  `--pcu-accent` alone recolours its shades as well. The README lists them all with their light
  and dark values (Themes and colours).

## [1.2.0] - 2026-12-07

### Added

- **Builds for the Ignition 2027 beta.** Ignition 2027 does not load modules built
  for 8.3, so a separate build against the 2027 beta SDK is published as a GitHub
  prerelease named `BETA for Ignition <version>`, for testing the beta only. On
  2027 the configuration checks use the platform's new way of refusing a
  configuration, so a refusal reads the same as on 8.3, and the tables of a
  configuration on PostgreSQL are found again after they were created (2027's
  PostgreSQL driver hid them from the platform's table check), the gateway page's
  Create Configuration button works, and a value stored with bad quality shows as
  bad in raw history and in aggregated views.
- **Box zoom and pan as two buttons.** The toolbar shows one button per drag tool,
  the one in use pressed, instead of one toggle. A drag with the middle mouse button
  now pans whichever tool is in use; Shift-drag still does the other tool.
- **Hide tags without history.** A gateway configuration can leave tags that store
  no history out of the tag browser and search (Hide Tags Without History, off by
  default). Off, they are listed as before, marked live, for their live values.
- **An unsaved chart survives signing in.** Perspective's sign-in loads the page
  again without the chart in the address, so a chart built before signing in was
  lost. The chart of an anonymous session is now kept in the browser tab and opens
  again once signed in, within 10 minutes.

### Fixed

- **Hover values beside a pinned trace.** Between a pinned x-trace and the edge of
  the chart, the hover trace showed no values when its boxes did not fit in the room
  up to the pinned line. They now reach past it wherever they cover no pinned value.
- **Save and Delete in white.** A rule that gives every button the chart's text
  colour outweighed the white text of Save and of Delete in its confirmation, and the
  blue of a pressed button.
- **Aggregated lines and bars on Ignition 8.3.0.** On 8.3.0 a history read of
  several aggregates of one tag returns its columns in an order of its own, so a
  long range could show a mean that was a minimum, a band from the wrong values,
  and every empty slice before the first stored value as bad quality. On releases
  before 8.3.3 each aggregate is now read on its own, and a slice with nothing
  stored shows as bad only when the value held through it was bad.

## [1.1.1] - 2026-12-04

### Fixed

- **Runs on every Ignition 8.3 release from 8.3.0.** 1.1.0 required 8.3.6. The
  module now declares 8.3.0 as its minimum and is built against the 8.3.0 SDK.
  On 8.3.0 and 8.3.1, which lack the platform's validating resource actions, the
  configuration checks (names, table prefixes, limits, the Switch Chart Storage
  confirmation, renames) run in front of the platform's own actions, so a
  configuration is refused with the same reason as on later releases.

## [1.1.0] - 2026-12-04

### Added

- **Responsive live delivery.** Set `liveDelivery` to `responsive` on a chart to
  send tag changes as they arrive, grouping bursts into at most ten deliveries per
  second. The chart keeps the original sample timestamps. Batched delivery remains
  the default.
- **Navigation in clean charts.** Set `cleanNavigation` to `true` to pan by dragging
  and zoom with Option-scroll, Alt-scroll or a touch pinch. Normal scrolling still
  moves the page. Reset range returns to the time range from before navigation,
  including Live if it was active.
- **Tag path exclusions.** A gateway configuration can exclude absolute tag paths
  and their descendants from browsing, search and tag-backed pens.

### Fixed

- The tag browser hides Ignition's `_types_` UDT definition tree. UDT instances
  remain browsable.

## [1.0.0] - 2026-12-01

First release: a Perspective trend component for Ignition 8.3, free and open source
(Apache-2.0), with a gateway page for its configurations. The README describes every
feature and setting; this is what v1.0.0 holds.

### Added

- **Trend component** (`PowerChart Ultra`) on Apache ECharts, and a **Time Range**
  component whose range charts follow.
- **Tag tree and search** inside the configured browse roots, with an "on the chart"
  mark; tags added by ticking or dragging them onto the chart.
- **Any historian**: tag pens read through the 8.3 tag history API (Core, SQL
  Historian, TimescaleDB, Factry and others), raw as stored, aggregated to the chart's
  width with a min/max band when a range holds more than the chart can show.
- **Bound pens**: SQL, LIMS, lab or calculated data bound into a pen, as rows or a
  dataset, with quality, min and max, and pen settings in the binding.
- **Calculated pens** (derivative, delta, offset, scale, sum and more) and **period
  comparison** (a day, week or year earlier, or from starts of your own).
- **Plots and axes**: one plot, a plot per unit, a plot per pen or plots set by hand;
  per-unit axes left and right, auto-ranged on the visible pens, with manual scales.
- **One time model**: quick ranges, relative expressions (`now-6h`, `now/d`), a
  calendar, live mode that appends without resampling, zoom, pan and their history.
- **X-trace** with values in each pen's unit and format, a phone readout, and a legend
  under the chart.
- **Step lanes** for Boolean, string and state pens with state colours; **bars per
  period**; **limits** (HiHi, Hi, Lo, LoLo) from the tag, the binding or the chart.
- **Data quality and gaps** shown clearly: bad quality as a red band, nothing stored
  as a break, live values that never jitter.
- **Alarms and notes**: alarm periods from an alarm journal, and notes stored as
  historian annotations that scripts and other charts see too.
- **Saved charts** with folders, sharing (private, everyone, roles), favourites, a
  "changed" mark, revert and delete; the whole chart also in the link.
- **Export** to CSV and Excel: every stored point over the range with real timestamps.
- **Synchronised charts** on one page, a **clean display** for dashboards and a
  layout that works on a phone.
- **Gateway page** (Services > PowerChart Ultra) on the platform's own resource
  components: named configurations with database connection, table prefix, roles,
  browse roots, allowed historians and limits, a status per configuration and Test
  Connection. Tables are created and kept up to date on any database Ignition supports,
  and a change applies to open charts without a restart.
- **Access checked on the gateway** for every request: the user from the session, tag
  paths inside the roots, the tag's own read permissions, and chart titles never told
  to someone who may not read the chart.
- A **sample project** with trend, dashboard, batch and synchronised-chart pages.
