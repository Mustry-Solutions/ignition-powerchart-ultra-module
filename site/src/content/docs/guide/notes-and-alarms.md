---
title: Notes and alarms
description: Put notes on a pen at a time or over a period, and show alarm periods over the chart.
---

## Notes

A note is a short text on a pen at a time, or over a period. It is stored in that pen's historian as
an Ignition 8.3 annotation: the same record `system.historian.storeAnnotations` writes and
`system.historian.queryAnnotations` reads. So notes made on the chart are seen by every chart and
script, and notes written by scripts show on the chart.

![Adding a note on a pen](../../../assets/note.png)

### Add a note

1. Click **Note** in the toolbar.
2. Click the chart where the note goes.
3. Type the note. Check its **Time**, and give **Until** for a period (a batch, a shift).
4. Pick the pen it is **On**. The dialog says which historian stores it.
5. Click **Add**.

A note at a time is a flag at the top of the plot; a note over a period is a band with its title.
Point at a flag to read the note.

### Change or delete a note

The **Pens** tab lists the notes in the range under **Notes in this range** ("2 notes in this range ↓"
jumps to them). Click a note from the historian to change its text or time, or to delete it, if you
may change notes. A note kept with the chart, and one from the view, cannot be changed there; its
tooltip says why.

### Who may add notes

The gateway configuration says which roles may add, change and delete notes in the historian
(**Roles That May Add Notes**). Empty: everyone who may save charts. The admin role always may. A
user who may not, and a chart without a tag pen, can still add a note that is kept with the chart
itself, not in the historian.

Any historian that keeps annotations works: the Core historian, the Mustry TimescaleDB historian and
others. The Core historian stores annotations through store and forward, so a note can take a
moment to show on other charts.

### Notes from the view

Integrators can bind annotations to the chart (batches, shifts, ...) with the `annotations` prop.
They show like notes, are listed as "From the view", and are changed where the binding reads them.
Turn notes off with **View > Notes**.

## Alarms

**View > Alarms** shows the alarm periods of the pens' tags over the chart, from the alarm journal
the gateway configuration names. The legend's head shows the alarm count; click it for the list.

- Without an alarm journal in the configuration, there is no alarm overlay.
- The overlay covers ranges up to 31 days.
- It finds alarms that went active up to 7 days before the range, and their clear up to about three
  months after it.
