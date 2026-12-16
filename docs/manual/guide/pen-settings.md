---
title: Pen settings
description: Change a pen's source, colour, name, unit, number format, how it is drawn, its plot and axis.
---

A pen's settings open from its name in the **Pens** tab, or from the pencil on its legend entry
(shown when you point at it; always shown on a touch screen). On a desktop they open in the side
panel's place, so the chart stays in view. Style changes show on the chart at once.

![Pen settings beside the chart](../assets/pen-settings-limits.png)

The arrows in the header (or **Alt+↑** and **Alt+↓**) step to the previous and next pen without
closing. **Done** or **Escape** closes the settings. Apply a source change before moving to
another pen or closing the editor.

## Source

For a tag pen, enter a full **Tag path** such as `[default]Line2/Flow` and press **Enter** or
**Apply**. The gateway checks the tag before changing the pen. If it refuses the path or another
pen already uses the tag, the current source stays in place. Press **Escape** in the field or
choose **Cancel** to discard the draft.

For a **Bound source**, choose one of the bindings supplied by the view. If another pen already
uses it, check where both sources will go and choose **Swap sources**. A hidden pen stays hidden.

The pen keeps its colour, style and any name, unit or format you entered. Calculations and limits
that refer to the pen now follow its new source.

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

In the **Pens** tab, Ctrl-click a pen's name (Cmd-click on macOS) to add it to the selection
or remove it. Shift-click selects a range from the last pen you toggled, in the order shown.
Shift-click again to extend or shorten that range. On a touch screen, tap **Select** and tick
the pens. Outside Select mode, a plain click opens one pen's settings.

With two or more pens selected, **Edit N pens** opens a sheet titled "Editing N pens".
For example, to make all the selected pens hold each value until the next sample, change
**Show as** to **Step line**. The chart updates as you edit.

You can also change **Colour**, **Shown on the chart**, **Line width**, **Dash** and **Axis**.
**Mixed** means the pens that support a setting have different values. Each pen keeps every
setting you leave alone. Pens with individual state colours keep them. Width and dash apply
to lines, step lines and areas.

**Done** in the editor returns to the selected pens. **Done** in the selection bar, **Escape**
or a click beside the pens clears the selection. Read-only charts offer no selection.

## Saved with the chart

All of these settings are part of the chart: they are kept in its link and when it is saved.
