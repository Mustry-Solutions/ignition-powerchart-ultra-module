---
title: Conditions, Chain View and Capsule Time
description: Mark when something is true, such as a pump running, and look at only those periods, end to end or over each other.
---

A condition is an expression that is true or false, such as `{PumpStatus} = "Running"` or
`{Flow} > 80`. The chart draws the periods it is true (capsules) as a thin lane above the plots,
with a light shade over the plots behind them.

![A condition: its periods as a lane above the plots, shaded over the pens](../../../assets/condition.png)

## Add one

1. Open the **Pens** tab, click **+ Add…** at its foot, then **Condition**.
2. Add its inputs and write when it is true, or pick a **Start from** example (above a value,
   equals a state, between two values, both true).
3. Set a **minimum duration** to leave short periods out, and **gaps under … bridged** to join
   periods apart by less.
4. Check what it gives (how many periods in the range, and how much of the time it is true), name
   it and click **Add**.

Its row in the Pens tab says how many periods the range holds; on a live chart the last one is
still open and grows as values come. Exported, a condition is a column of 1 and 0.

## Chain View

**⛓ Chain View** on the condition's row (or **View > Chain View: …**) shows only its periods, end
to end. The time between two periods is cut out: a narrow grey band, the same few pixels wide
however long the cut, says how much ("2 h 27 min cut"). Each period's start is labelled with its date and time, and the ticks inside it are its own
times.

![Chain View: the pump's runs end to end, each cut a grey band](../../../assets/chain-view.png)

Hover, x-traces, notes, alarms and range brushes keep their real times, and zoom and pan work along
the chain. The chip beside **View** says the view is on; its **✕** goes back to the continuous time
axis (as does **View > Time > Continuous**).

## Capsule Time

**⧉ Capsule Time** (or **View > Compare with > Capsule Time: …**) lays the periods over each other
from their start, to compare them: the time axis counts from the start ("+1 h"). Each period is a
solid line in a colour of its own, the same on every pen: the newest in the pen's own colour, the
older ones in distinct colours. The legend's head lists the older ones by their start.

![Capsule Time: each run of the pump from its start, each in its own colour](../../../assets/capsule-time.png)

To change a period's colour, click its swatch in the Pens tab's list of periods; **↺** beside it
gives back its default. The colours chosen go with the chart, in its link and its saved chart.

Picking a period comparison (a day, a week, other times) ends Capsule Time; the regular comparisons
are not drawn in either view.

## Which periods

While a view is on, the Pens tab lists the condition's periods under its row, newest first, with
their start and duration. Show **the last 3, 5, 10 or 20**, or tick the ones you want (at most 20).
A period already true when the chart's range starts is left out: its real start is not in the range.

The view, its condition and the periods picked go with the chart: in its link and its saved chart.
