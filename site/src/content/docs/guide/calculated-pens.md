---
title: Calculated pens
description: Add a pen worked out from other pens, such as a rate of change, a difference or a sum, in Ignition's expression language.
---

A calculated pen is worked out in the browser from other pens on the chart: on the data on screen,
and on the raw data when you export.

![The editor of a calculated pen: its inputs with their names, the expression and its result](../../../assets/calculated-pen.png)

## Add one

1. Open the **Pens** tab and click **+ Add…** at its foot, then **Calculated pen**.
2. Pick a **Start from** example (a rate per hour, a change per point, a scale and offset, a sum,
   a difference), or add inputs under **Inputs** and write the expression yourself.
3. Check what it gives under the expression: the last value, its time and how many points.
4. Give it a **Name** (and a **Unit**, if the one it follows from its inputs is not right), and
   click **Add**.

## Inputs

Each input is one of the chart's pens, with the name the expression calls it by in braces:
`{Flow}`. A tag pen is named by the end of its path, made longer when two pens would share a name.

- **Put one in the expression**: drag it to where it goes, or click it to put it in at the cursor.
  A pen row dragged from the Pens tab onto the expression becomes an input too.
- **Rename it**: type another name beside it. The expression follows.
- **Hide it from the chart**: the eye beside it. A hidden input is still read for the calculation.
- **Add one**: **+ Add an input from the chart's pens…**. A pen that uses this one (also through
  others) is greyed out there: a calculation cannot go round in a circle.

## Expressions

Ignition's expression language, as far as it fits a trend: `+ - * / % ^`, comparisons,
`&& || !`, text in quotes, and `if`, `abs`, `round`, `min`, `max`, `coalesce` and the other math
functions. Four trend functions are PowerChart Ultra's own:

| Expression | Result |
|---|---|
| `derivative({Level}, 3600)` | Change per hour (per second without the 3600) |
| `delta({Counter})` | Change since the previous point |
| `previous({Status})` | The value at the previous point |
| `movingAvg({Flow}, 600)` | The average over the last 600 seconds |

**Functions** in the editor lists them all with an example; a click puts one in at the cursor. The
full rules are in the [reference](/reference/calculated-pens/).

On a long range the chart reads aggregated data. The pen is then worked out from each slice's
average, with a band from its lowest and highest value, and says **from aggregated data, zoom in
for raw**.

## Change one

Open the calculated pen's [settings](/guide/pen-settings/): its expression is under its name, and
**Edit the expression…** opens the editor. Changes apply with **Apply**, not as you type, because a
half-typed expression is not a pen. Calculated pens take limits only as typed values.

A condition, a pen that is true or false, is added from the same menu: see
[Conditions, Chain View and Capsule Time](/guide/conditions/).
