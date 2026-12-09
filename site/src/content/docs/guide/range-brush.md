---
title: Range brush
description: Mark a span on the chart and read each pen's minimum, maximum, average, change, first and last value there, and more.
---

The range brush answers "what did this do between 10:00 and 11:30?" without zooming in. Pick it with
the third drag tool beside **Box zoom** and **Pan** (two lines with a span between them), then drag
across the plot. The chart keeps its range; a band marks the span, and a table under the chart gives
each pen's statistics over it.

![Two range brushes over flow, tank level and mode, with each pen's statistics in the table under the chart](../../../assets/range-brush.png)

| To | With a mouse | On a touch screen |
|---|---|---|
| Mark a span | Drag across the plot with the range brush | Pick **Range brush** in the **⋯** menu, then drag with one finger |
| Mark a span from the keyboard | With the range brush picked: Enter on the plot at the start, move with the arrow keys, Enter again at the end (Escape cancels) | |
| Pan while the brush is picked | Shift-drag, or drag with the middle button | Tap **Done**, then drag (two fingers pinch to zoom) |
| Remove a brush | × beside its number, on the chart or in the table | × in its readout |
| Remove them all | **Clear all** above the table | **Remove all** under the readout |
| Pick the columns | **Columns** above the table | (the columns picked on a wider screen) |
| Give the table another height | Drag the border between the chart and the table, or focus it and use the arrow keys; double-click it, or Enter on it, for the table's own height | |

## The table

One row per visible pen, in the legend's words, with its unit beside the name and its numbers in
the pen's number format. **Columns** above the table picks the statistics it shows; the first six
below show unless the view's `brushColumns` prop says otherwise:

| Column | What it is |
|---|---|
| **Min**, **Max** | The lowest and highest value in the span |
| **Avg** | The average over the span, weighted by time: a value held for an hour counts six times as much as one held for ten minutes |
| **Delta** | **Last** minus **First** (a rise with a `+`) |
| **First**, **Last** | The value at the span's start and at its end, as an x-trace reads it there; where an edge has none (a gap, bad quality, before the data), the first or last good value inside the span |
| **Median** | The middle one of the values stored in the span (of an even number, the mean of the two in the middle) |
| **Sum** | The total of the values stored in the span |
| **Std dev** | The standard deviation of the values stored in the span, as of a sample (divided by their number less one) |
| **LCL**, **UCL** | The control limits: the mean of the values stored in the span minus and plus three standard deviations |

**Avg** is weighted by time, as the line is drawn; **Median**, **Sum**, **Std dev**, **LCL** and
**UCL** take each value stored in the span once, whatever time it held, as a historian's
aggregates do. With one value there is no spread, so no **Std dev**, **LCL** or **UCL**. A step
lane has no arithmetic: its row fills **First**, **Last** and **Delta** only, and its other cells
say so when you point at them.

The columns you pick go with the chart: in its link and its saved chart, as the brushes do, without
marking it **Changed**. **The view's columns** at the foot of the menu goes back to the view's.

The table takes at most about a third of the component's height and scrolls beyond that. Drag the
border between the chart and the table for another height; the chart keeps at least 160 pixels.
The height is kept for that chart in this browser (a saved chart by its id, an unsaved one by its
page), not in its link.

A pen compared with an earlier period has a row under it for each comparison, over the same span of
the chart. Up to six brushes are kept, numbered in the order you drew them; a seventh takes the place
of the oldest. Each is a group in the table with its span and length, **Zoom to** (the chart zooms to
the brush with a little room on each side) and ×.

## Where the numbers come from

The statistics are worked out in the browser from the data the chart already holds, never read again
for a brush. Over a long range a pen is read as one slice per pixel, its average with its minimum and
maximum: then **Min** and **Max** are the slices' own minimum and maximum, **Avg** weighs the slices'
averages, **Median** is the median of the slices' averages, **Sum**, **Std dev**, **LCL** and
**UCL** are left empty (a total of averages is no total of the values, and averages hide the spread
within each slice; their tooltips say to zoom in), and the pen's row has a **≈** with a note under the group ("≈ From averages of 1 minute with
their min and max: zoom in for raw values"). Zoom in on the brush (**Zoom to**): once the chart's range
holds few enough stored values for its width, it reads them raw, and the numbers are exact.

- **Bad quality and gaps** are left out of every number. The row says for how long ("bad quality for
  2 h 3 min"); a pen without a good value in the whole span says so instead of numbers.
- **Uncertain values** count, and the row says "includes uncertain values".
- **Step lanes** (booleans, states, text) give their state at each edge and, under **Delta**, how
  often the state changed. Nothing is added up.
- **Bars per period** say to hover a bar: a bar is already a statistic of its period.
- **Calculated pens** are worked out like any other pen; from aggregated inputs they say so.
- A span reaching beyond now ends at now.

## Brushes stay put

A brush keeps its times while you pan, zoom or go Live: on a live chart it moves left with the data.
A brush outside the data the chart holds (you panned far away, or a link brought one from another
day) is listed with "Outside the data the chart holds now" and **Show it**, which brings the chart
there. A brush only partly inside it (part of it before the history read, or after now) gives the
numbers of the part it holds and says so; **Zoom to** reads the rest.

Like pinned x-traces, brushes are a reading rather than a change: they are kept in the address, a
copied link and a saved chart, and never mark the chart **Changed**. Charts in one
[sync group](/integrate/sync/) share them as they share pinned traces: a brush drawn on one shows on
every chart of the group, each with its own table for its own pens, and removing one removes it
everywhere. A clean dashboard tile in the group shows none and leaves the group's alone.

## On a phone

The toolbar has no drag tools: pick **Range brush** in the **⋯** menu. A strip above the chart says a
finger now marks a span, with **Done** to go back to panning. The brush's statistics take the
legend's place, one brush at a time with ‹ › between them, each pen's numbers three to a line, in
the columns the chart shows (picked on a wider screen, or the view's). With pinned traces and brushes both, the one you added last is shown.

## Dashboards

A clean display (`display: "clean"`) has no range brush and shows no brushes.
