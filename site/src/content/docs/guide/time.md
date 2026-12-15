---
title: Time range and live
description: Pick a range with quick ranges, dates or relative expressions, move through time, and follow the clock.
---

The chart has one time model. You pick a range; when its end is "now", the chart is live and new
values are appended as they arrive. There is no separate realtime mode.

## The time picker

Click the range button ("Last 8 hours") to open the picker.

![The time picker with quick ranges, From and To, and a calendar](../../../assets/time-picker.png)

- **Quick ranges** on the left apply in one click. The one checked is the range being picked.
  Integrators can change the list (see [quick ranges](/reference/props/#quick-ranges)); with more
  than 12 entries the list gets a search field.
- **From** and **To** take a date and a time, on a 24-hour clock, in the chart's time zone (shown
  at the bottom left).
- **Now** on To makes the range follow the clock.
- **The calendar**: click the first day, then the last. A band previews the range, which runs to the
  end of the last day (shown as `24:00`).
- **Recent** lists the ranges you applied last.
- **Lock the span**: moving the range or typing one edge keeps its length. A click on a day then
  moves the whole range there.
- **Enter** applies, **Escape** cancels. A From or To that does not read is marked and says why;
  **Apply** waits until it reads.

## Relative expressions

**Relative expression** swaps the date and time fields for Grafana-style expressions.

![From and To as relative expressions](../../../assets/time-picker-relative.png)

| Expression | Means |
|---|---|
| `now` | Now. As To, the range follows the clock. |
| `now-6h` | 6 hours ago. Units: `s`, `m`, `h`, `d`, `w`, `M` (month), `y`. |
| `now/d` | Today 00:00. As To, the end of today. |
| `now-1d/d` | Yesterday 00:00 (as From) or the end of yesterday (as To). |
| `now/w` | This week's Monday 00:00. Weeks start on Monday. |
| `now/d+6h` | Today 06:00: offsets after a rounding. |
| `2026-11-26 08:00` | An absolute time. |

A range relative to now stays relative when the chart is saved or linked, so a saved "Last 7 days"
always opens on the last seven days. Rounding works in the chart's time zone.

## Moving through time

- **‹** and **›** move back and forward by half the range.
- **Zoom out** (the magnifier) doubles the range around its middle. A live chart stays live.
- **Live** jumps to now and follows the clock. Panning or zooming into the past stops it.
- **Back** and **Reset** in the toolbar undo zooms and pans. See [Zoom and pan](/guide/zoom-and-pan/).

## Live

A live chart appends new values as the tags change. It never re-reads and resamples the whole
window, so the values already on screen do not move. If the connection to the gateway drops and
values may have been missed, the chart reads its range again by itself.

## Time zone

Times are shown in the chart's time zone: the browser's, unless the view sets one with the
`timeZone` prop. The axis, the x-trace, notes and exports all use it.

## Limits

The configuration on the gateway may set a maximum range. A quick range longer than that cannot be
picked (its tooltip says why), and a longer range typed in the picker keeps its end and loses its
start. A longer range from a link or a saved chart opens on its latest part, with a notice; in a
synchronised group the chart shows the latest part of the group's range and says "limited by
configuration".
