---
title: Plots and axes
description: Stack pens into plots, and scale and move value axes.
---

## Plots

A chart has one or more plots stacked above each other, all on the same time axis. The **Plots**
menu arranges the pens in one click:

![The Plots menu](../../../assets/plots-menu.png)

- **One plot**: every pen in one plot, with an axis per unit.
- **A plot per unit**: pens with the same unit share a plot.
- **A plot per pen**: each pen in its own plot.

To arrange plots by hand, pick a plot in a pen's [settings](/guide/pen-settings/), or drag pens in the
**Pens** tab onto another plot or onto **Drop a pen here for a new plot below**. The Pens tab lists
the pens plot by plot.

With a fourth unit on one plot, the chart switches to a plot per unit and says so, with **Undo**. One
plot picked by hand stays one plot with any number of units. On a narrow screen where the axes side by
side would leave too little room to plot, the chart shows a plot per unit and One plot cannot be
picked.

State lanes (booleans, states, text) are always rows under the plots.

## Value axes

Pens with the same unit share an axis. Axes alternate left and right. Each axis is auto-ranged on
the **visible** pens only: hiding a pen in the legend rescales the axis to the others.

| To | Do |
|---|---|
| Scale an axis | Drag it up or down: it scales around the point you grabbed. Or scroll on it. |
| Move an axis | Shift-drag it. |
| Go back to automatic | Double-click it. **Reset** in the toolbar resets every axis. |

A plot with bars always shows zero, because a bar's height is its value. Limits near the data are
taken into the automatic range; a limit far away is not, so it does not flatten the line.

## Time axis

Ticks fall on whole minutes, hours, midnights, Mondays and months in the chart's time zone, with the
date written where the day changes, on a 24-hour clock.
