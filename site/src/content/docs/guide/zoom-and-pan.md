---
title: Zoom and pan
description: Box zoom, wheel zoom, panning, and the zoom history.
---

| To | With a mouse | On a touch screen |
|---|---|---|
| Zoom into a box | Drag across the plot | |
| Pan (move in time) | Drag with the middle button, Shift-drag, or drag with the pan tool | One finger |
| Zoom in or out | Scroll on the plot | Pinch |
| Go back | **Back** in the toolbar, or double-click the plot | **Back** |
| Start again | **Reset**: the first range and automatic axes | **Reset** |

Two buttons beside **Reset** pick what a drag does: **Box zoom** (a dashed box) or **Pan** (arrows in
four directions). The one in use is pressed. Shift-drag always does the other one, and a drag with the
middle mouse button always pans, whichever tool is in use.

Zooming into the past, or panning there, stops **Live**. **Live** brings the chart
back to the present.

## Zoom history

Every zoom and pan is kept in a history of up to 50 steps. **Back** returns to the previous range;
**Reset** to the range the chart started with.

## What changes when you zoom

When a range holds more points than the chart is wide, a pen is drawn from one slice per pixel, with
its mean as the line and its minimum and maximum as a band. Zoom in far enough and the raw stored
points come back. Bars per period never change when you zoom or pan: a finished period always holds
the same values.

## X-traces stay put

Pinned x-traces stay at their timestamp while you pan and zoom. See
[X-trace and readings](/guide/x-trace/).

## Value axes

Dragging on a value axis scales or moves that axis, not time. See
[Plots and axes](/guide/plots-and-axes/#value-axes).

## Dashboards

A clean dashboard display has no zoom: the wheel scrolls the page. See
[Dashboards](/integrate/dashboards/).
