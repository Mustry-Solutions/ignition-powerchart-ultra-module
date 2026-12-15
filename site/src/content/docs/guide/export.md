---
title: Export
description: Export every stored point of the pens on screen to CSV or Excel.
---

**Export** in the toolbar writes the pens on screen over the visible range to a file.

![The Export menu](../../../assets/export-menu.png)

- **CSV (.csv)** or **Excel (.xlsx)**.
- Every stored point: raw data over the whole visible range, not what the chart drew.
- One column per pen, headed with its name (the whole tag path, or the name set on the chart) and
  unit, and real timestamps in the chart's time zone.
- The Excel file has a **Chart** sheet that says what was exported.
- Bound pens are exported as bound, and calculated pens are worked out on the raw data.

## Hidden pens

A pen hidden in the legend is not exported. A calculated pen's inputs are read even when they are
hidden, but only the pens on screen get a column.

## Size

The gateway configuration sets **Maximum Export Points**: the most points in one file, counting
every pen (bound and calculated too), at most 20,000,000. No single tag read for an export may give
more. A larger export is refused and says so: export a shorter range or fewer pens.

The configuration's maximum range also applies to exports.

## Bound pens that follow the range

If a bound pen's binding follows the visible range, the export waits a few seconds for the binding to
catch up ("Waiting for bound pen data…"). If it does not, the export says so instead of writing old
rows. See [Bound pens](/integrate/bound-pens/).
