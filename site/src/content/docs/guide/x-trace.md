---
title: X-trace and readings
description: Read every pen's value at a time, pin traces, and compare times.
---

## Hover

Point at the chart to see a trace line and each pen's value at that time, in the pen's own unit and
number format. The time is written in full in a badge on the time axis.

## Pinned traces

Click the chart to pin an x-trace. **Ctrl-click** or **Alt-click** pins another one, so you can read
two times side by side. The × in a trace's time badge removes it.

![Two pinned x-traces with a box per pen](../../../assets/x-trace.png)

- Each pen has a box with its value, unit and label. Boxes never overlap.
- Traces stay at their timestamp while you pan and zoom.
- **View > A click adds a trace** makes every click add a trace instead of moving the last one.
- Pinned traces are kept in the chart's link and when it is saved.

## What a box can say

| Box | Meaning |
|---|---|
| `124.1 m³/h  Line1/Flow` | The value at that time. |
| A value marked uncertain | The stored value has uncertain quality. |
| `nothing stored since 05:36` | The time falls in a gap: nothing was stored for longer than the tag stores at least. |
| `▲ Hi`, `▼ LoLo` | The value is beyond a limit. See [Limits](/guide/limits/). |
| `avg of Mon 30 Nov 01:00 to 02:00` | A bar per period: what the bar is and its period. See [Bars per period](/guide/bars/). |
| `1 day earlier` | A comparison's value. See [Comparing periods](/guide/comparisons/). |
| A state's text | A state lane's value at that time, such as `Auto`. |

## On a phone

On a phone, a tap pins a trace and its values replace the legend, one row per pen. See
[Phone and tablet](/guide/mobile/).

## Synchronised charts

Charts in the same sync group share the hover line and the pinned traces. See
[Synchronised charts](/integrate/sync/).
