---
title: Pen settings
description: Change a pen's colour, name, unit, number format, how it is drawn, its plot and axis.
---

A pen's settings open from its name in the **Pens** tab, or from the pencil on its legend entry
(shown when you point at it; always shown on a touch screen). On a desktop they open in the side
panel's place, so the chart stays in view. Every change shows on the chart at once.

![Pen settings beside the chart](../../../assets/pen-settings-limits.png)

The arrows in the header (or **Alt+↑** and **Alt+↓**) step to the previous and next pen without
closing. **Done** or **Escape** closes the settings.

## Appearance

- **Colour** and **Shown on the chart**.
- **Show as**: how the pen is drawn.

| Show as | Use it for |
|---|---|
| Line | Most analog values. The default. |
| Step line (holds each value) | Values that hold until the next one, such as setpoints. |
| Area | A line filled to its axis. |
| Bars | One bar per stored point, or one bar per period. See [Bars per period](/guide/bars/). |
| Points | Samples without a line between them, such as lab results. |
| State lane (booleans, states, text) | A row under the plots with each state's text and colour. |

A boolean, string or state tag is drawn as a state lane by default. A lane's **State colours** can be
set per state; unset, a boolean's True is a deep teal and False grey. The gateway configuration can
give states colours for every chart, and a binding can give its own.

## Label

- **Name**: the name in the legend, the x-trace and exports. Empty: the tag path.
- **Unit**: the engineering unit. Pens with the same unit share an axis.
- **Number format**: an Ignition-style pattern such as `#,##0.0`, `0.00`, `0.0%` or `0.00E0`.

Left empty, a field keeps the pen's own value from its tag or binding, shown in grey.

## Place

- **Plot**: the plot the pen is in, or **New plot below**. See [Plots and axes](/guide/plots-and-axes/).
- **Axis**: Automatic, Left or Right.
- **In the legend**: **Move up** and **Move down** change its place in the legend and the Pens tab.

## Limits

HiHi, Hi, Lo and LoLo lines and bands. See [Limits](/guide/limits/).

## Remove from chart

Takes the pen off. For a tag pen this is the same as unticking it in the tag tree.

## Several pens at once

To change the same setting on several pens, select them in the **Pens** tab:

- **Ctrl-click** (**Cmd-click** on macOS) a pen's name to add it or take it off; **Shift-click**
  selects every pen from the last one picked.
- On a touch screen, tap **Select**: a box shows beside each pen, and a tap picks it.

A plain click still opens one pen's settings. **Escape**, a click beside the pens, or **Done**
puts the selection back.

With two or more selected, **Edit N pens** opens their settings, titled "Editing N pens"; the
legend marks the pens being edited. It has **Colour**, **Shown on the chart**, **Show as**, **Line
width**, **Dash** and **Axis**. A setting the pens differ in shows **Mixed**. Only what you change
is set on every selected pen; everything else stays as each pen has it. A state lane or a
condition keeps its own Show as, colour and axis, and line width and dash only go to pens drawn as
a line or area. A read-only chart offers no selection.

## Saved with the chart

All of these settings are part of the chart: they are kept in its link and when it is saved.
