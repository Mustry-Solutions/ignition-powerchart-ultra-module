---
title: The chart at a glance
description: The parts of the chart and what each control does.
---

![The chart with its side panel, toolbar, plots and legend](../../../assets/trend.png)

## Title bar

- **Side panel button** (left): shows or hides the side panel.
- **Title**: "Unsaved chart", or the saved chart's title with its star. **Changed** appears while
  the chart on screen differs from the saved one.
- **Save**: saves the chart, or the changes to a saved chart. See
  [Saved charts and favourites](/guide/saved-charts/).
- **Share** (a saved chart you may share): who may open it. See [Sharing and links](/guide/sharing/).
- **⋯** (more chart actions): **Copy link**, **Save a copy…**, **Rename…**, **Revert to saved**,
  **New chart** and **Delete…**. Only the actions you may use are shown.

## Toolbar

On the left, things that change what the chart shows:

- **Plots**: one plot, a plot per unit or a plot per pen. See [Plots and axes](/guide/plots-and-axes/).
- **Note**: click the chart where a note goes. See [Notes and alarms](/guide/notes-and-alarms/).
- **View**: comparisons, data point markers, the min/max band, notes, alarms, whether a click adds a
  trace, and **Chart settings…**, which holds all of these in one place.
- **Export**: CSV or Excel. See [Export](/guide/export/).

On the right, things that move through time:

- **Back** (curved arrow): the previous range. Double-clicking the plot does the same.
- **Reset**: the first range and automatic axes.
- **Box zoom** and **Pan**: what dragging on the plot does, the one in use pressed. Shift-drag does the
  other; a middle-button drag always pans.
- **‹ Range ›**: the time picker, with back and forward by half the range.
- **Zoom out** (magnifier) and **Live**. See [Time range and live](/guide/time/).

## Side panel

- **Tags**: the tag tree and search, and the bound pens of the view. See
  [Adding pens](/guide/pens/).
- **Pens**: the pens on the chart, plot by plot, with their point counts, and the notes in the range.
  Click a pen's name to open its settings; drag pens between plots. **+ Add…** at its foot adds a
  calculated pen or a condition.
- **Charts**: your favourites, your charts and the charts shared with you. See
  [Saved charts and favourites](/guide/saved-charts/).

## Plot area and legend

- The plots, each with value axes on the left and right; step lanes for state pens under them; the
  time axis at the bottom.
- Note flags and note periods at the top, alarm periods when alarms are on.
- The legend under the time axis names every pen. Point at a pen to bring it forward, click to hide
  or show it, Alt-click to show only that pen. The pencil opens its settings. See the
  [legend reference](/reference/legend/) for the details.
- Point at a pen to see how long its last read took: the whole wait and, of it, the historian's
  query on the gateway. **View > Load times** writes them after each pen's unit
  (`0.42 s · query 0.35 s`); on a phone they are in the Pens sheet, opened from the legend. Use it
  to see which pens are slow.

## States you may see

| What you see | Meaning |
|---|---|
| A spinner in place of a legend swatch | That pen's history is being read. |
| "Loading" in the toolbar (on a phone) | A read is on its way while a pinned trace or a range brush takes the legend's place. |
| No data in this range | Nothing was stored for the pens in the range. |
| A red band | Bad quality was stored for that time. |
| A break in the line | Nothing was stored for longer than the tag stores at least. See [Historians, gaps and quality](/admin/historians/). |
| ⚠ on a legend item | The pen has an error; its tooltip says what. |
| A hollow legend swatch | The pen has no data in the range. |
| "limited by configuration" | The range is longer than the configuration allows; the chart shows the latest part. |
