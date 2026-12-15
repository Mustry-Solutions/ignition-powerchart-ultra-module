---
title: "Calculated pens and conditions"
description: "The expressions calculated pens and conditions take, conditions, Chain View and Capsule Time."
---

**+ Add…** at the foot of the Pens tab adds a **calculated pen** (a value worked out from
other pens) or a **condition** (when something is true, as periods). Both open the same
editor:

- **Inputs**: the chart's pens the expression uses, each with the name it calls it by in
  braces (`{Flow}`; a tag pen is named by the end of its path, made longer while two would
  share a name). Rename one and the expression follows. Drag an input, or a pen row from the
  Pens tab, into the expression where it goes, or click it to put it in at the cursor. The eye
  hides an input from the chart; it is still read for the calculation. A pen that uses the one
  being edited (also through others) cannot be its input. At most 20 inputs.
- **Expression**: Ignition's expression language, as far as it fits a trend, with **Start
  from** examples and the **Functions** reference in the editor. Under it, what it gives over
  the chart's data now: the last value and how many points, or for a condition how many periods
  and how much of the range it is true. A calculated pen's unit follows its inputs' (kept
  through sums and differences, a rate per hour gets `/h`) until you type one.
- A condition has a **minimum duration** (shorter periods are left out) and **gaps under …
  bridged** (periods apart by less are one).

Expressions are worked out in the browser, on the data on screen and on the raw data of an
export. Series are combined at every timestamp of any of them, each holding its last value.

## Expressions

| Writes | Means |
|---|---|
| `{Flow}` | An input, by its name |
| `+ - * / % ^` | Add, subtract, multiply, divide, remainder, power; `+` joins text |
| `= != < <= > >=` | Compare (`==` and `<>` read as `=` and `!=`); text compares as written, in its letters |
| `&& \|\| !` | And, or, not |
| `"text"`, `true`, `false`, `null` | Text in double or single quotes, true and false, no value |

Ignition's functions: `if(c, then, else)`, `abs`, `round(x[, decimals])`, `floor`, `ceil`,
`sqrt`, `pow`, `log`, `log10`, `exp`, `min(a, b, ...)`, `max(a, b, ...)`,
`coalesce(a, b, ...)` and `isNull(x)`, as Ignition has them. Trend functions, which Ignition
has no equivalent of:

| Function | Result |
|---|---|
| `derivative({Level})` | Change per second; `derivative({Level}, 3600)` per hour |
| `delta({Counter})` | Change since the previous point |
| `previous({Status})` | The value at the previous point, so `{Status} != previous({Status})` marks each change |
| `movingAvg({Flow}, 600)` | The average of the points over the last 600 seconds |

Over aggregated data (a long range) each point is a slice's average, and each slice's lowest
and highest value go through the expression too where it keeps their order: a calculated pen
gets a min/max band, and a condition knows whether a slice is wholly true, wholly false or holds
an edge (put in its middle). The editor and the pen's tooltip then say **from aggregated data,
zoom in for raw**. A chart saved before inputs had names keeps its expressions: their
`offset(x, k)`, `scale(x, k)`, `sum(...)` and `avg(...)` still read as `x + k`, `x * k` and
the sum or average of their arguments.

## Conditions

A condition is drawn as a thin lane above the plots, a block for each period it is true, with a
light shade of its colour over every plot behind it. Its row in the Pens tab says how many
periods the range holds (the last one still open on a live chart, growing as values come), and
its legend entry and x-trace say whether it is true. Exported, a condition is a column of 1
(true) and 0 (false) at the real times it changes.

## Chain View and Capsule Time

Both show only a condition's periods, and are turned on from the condition's row in the Pens
tab (**⛓ Chain View**, **⧉ Capsule Time**) or the View menu, which lists them once the chart
has a condition: **Capsule Time: …** under **Compare with**, and **Chain View: …** under
**Time** beside **Continuous**. The view that is on is a chip beside View; its **✕** ends it.
Under the condition's row the Pens tab lists its periods with their start and duration: show
the last 3, 5, 10 or 20, or tick those you want (at most 20). A period already true when the
range starts is left out of both views, since its real start is not in the range.

- **Chain View**: the periods end to end, the time between them cut out. Each cut is a narrow
  grey band that says how much it left out ("2 h 27 min cut"), each period's start is labelled
  with its date and time, and the ticks inside a period are its own times. The x-trace, notes,
  alarms and range brushes keep their real times; zoom and pan work along the chain. Each
  period is read on its own, sized to its share of the chain, so a zoom reads raw data sooner.
- **Capsule Time**: the periods laid over each other from their start, along a time axis that
  counts from it ("+1 h"). Each period is a solid line in a colour of its own, the same on every
  pen: the newest in the pen's own colour, the older ones in distinct colours. A swatch beside
  each period in the Pens tab changes its colour (**↺** gives back its default), and the chosen
  colours go with the chart. The condition's lane is left out, since every period starts at the
  same place. The legend's head lists the older periods by their start, as it lists comparisons. Picking a period
  comparison (a day, a week, other times) ends it, and the regular comparisons are not drawn in
  either view.
- **Reference periods** (Capsule Time): **☆** beside a period in the Pens tab pins it as a
  reference, such as a golden batch, kept whatever range the chart shows afterwards: a period with
  its own start and end only (not one the range cuts, one that starts or ends where the condition has
  no value (bad quality or a gap), nor one known only roughly from aggregated data: zoom in to pin it). Up to three,
  each with a name you type (`Golden, product A`), are drawn from the same start as a thicker
  dashed line in each pen's own colour, named in the legend's head and the x-trace, and the axis
  reaches as far as the longest of them. **×** removes one. With references, the periods shown
  leave room for them (20 reads in all, the newest periods kept). Chain View shows the chart's own
  periods only.

The view, its condition, the periods picked and the reference periods are part of the chart's
state: its link and its saved chart open on the same view. An export always has the real timestamps.

**From the view's props.** The `view` prop opens a view of a condition from the page, for example
from a click in a list of batches that shows this batch against a golden one. It applies to the
view's own chart and again on each change; empty, the chart's own view stays as it is. `condition`
names a condition on the chart (ignoring case), or defines one to add when the chart has none of
that name: its `name`, its `expression` with its `inputs` by name as tag paths (a tag not on the
chart is added hidden), and optionally `minimum` and `bridge` in milliseconds. `periods` picks the
condition's periods (each the one its middle falls in, so a list's times a few seconds off still
pick it) and moves the chart's range to cover them, 5% on each side, not live; without them
`last` shows the latest so many. `refs` are the reference periods.

```json
"view": {
  "mode": "capsule",
  "condition": {"name": "Running", "expression": "{Status} = \"Running\"",
                "inputs": {"Status": "[default]Line2/PumpStatus"}},
  "periods": [{"start": 1796018400000, "end": 1796032800000}],
  "refs": [{"name": "Golden, product A", "start": 1795413600000, "end": 1795435200000}]
}
```

A condition named that the chart does not have, with no definition, leaves the chart as it is and
says why. The sample project's `/runs` page sets the prop from two buttons (`pcudemo.runView`).
