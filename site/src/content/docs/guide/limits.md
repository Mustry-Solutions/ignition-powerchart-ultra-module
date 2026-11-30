---
title: Limits
description: Show HiHi, Hi, Lo and LoLo limits from the tag's alarms, a binding, or values you type.
---

A pen can show four limits: **HiHi**, **Hi**, **Lo** and **LoLo**. They come from the tag's alarm
setpoints (or its engineering range), from the view's binding for a bound pen, or from values you
type.

![A tank level with its four limits from the tag's alarms](../../../assets/pen-settings-limits.png)

## Show a pen's limits

1. Open the pen's [settings](/guide/pen-settings/).
2. Under **Limits**, tick **Show limits**.
3. Pick how they are **Drawn as**: **Lines**, **Band**, or **Both**.

Each level has a row. Left empty, its field shows the tag's value in grey with where it comes from
(`alarm High level`). Type a value to use your own, or untick a level to leave it out. A level the
tag does not give reads *Not set*.

- **HiHi and LoLo from the engineering range** uses the tag's engineering high and low for those
  two levels instead.
- **Mark the line beyond its limits** (on by default): beyond a limit the line takes the limit's
  colour, with a light shade and a stitched pattern, so an excursion shows by more than colour.

## How alarms become limits

An *Above Setpoint* alarm is a high limit, a *Below Setpoint* alarm a low one, and an *Outside
Setpoints* alarm gives both. Of the high limits the lowest is Hi and the highest HiHi; of the low
ones the highest is Lo and the lowest LoLo. A single high limit is Hi unless the alarm is named as a
HiHi (`HiHi`, `High High`, `HH`). Only enabled alarms with a setpoint count.

## Current limits on older ranges

A tag keeps no history of its setpoints. So on a range that reaches back more than an hour, levels
from the tag are called **current** (`Current Hi 82.0 %`): they may not be what applied then. Type a
level to give the one that did. Typed levels and a binding's are never called current.

## While the limits are shown

- The chart reads the tag's alarms again every 15 seconds, so a changed setpoint shows within 15
  seconds.
- An x-trace box adds `▲ Hi` or `▼ LoLo` after a value beyond a limit.
- A value typed out of order (Hi under Lo, say) is not taken on: the field says why, and
  **Restore the last limits** goes back.

Limits are not drawn on bars of a sum or count per period, which are in other units than the pen.
The full rules are in the [limits reference](/reference/limits/).
