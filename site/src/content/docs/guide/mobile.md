---
title: Phone and tablet
description: How the chart works on a phone and a tablet.
---

The chart adapts to the width of the component, not the device.

<div class="pcu-shots">

![The chart on a phone](../../../assets/phone.png)

![A pinned trace's values replace the legend](../../../assets/phone-readout.png)

</div>

## Phone (under 600 px wide)

- The side panel is a drawer that starts closed. Open it with the button at the top left.
- The toolbar wraps; **Plots** and **View** say their word beside the icon.
- One finger pans, two fingers pinch to zoom.
- **Tap the chart to pin a trace.** Its values replace the legend: the time, ‹ › to step between
  pinned traces, × to remove it, and each pen's label with its value. "2 more readings ↓" says how
  many rows are below. Removing the last trace brings the legend back.
- **Range brush** in the **⋯** menu: a finger then marks a span instead of panning (a strip above
  the chart says so, with **Done**). The brush's statistics replace the legend, one brush at a time
  with ‹ ›, each pen's Min, Max, Avg, Delta, First and Last in two lines of three.
- The legend has two columns of rows a finger can hit. **+N more** opens a sheet with every pen, its
  whole path, a checkbox and a pencil for its settings.
- A pen's settings and other editors take the whole component, with **‹ Chart** to go back.
- The time picker opens as a sheet, with the quick ranges and a custom range as two sections.
- When the unit axes side by side would leave too little room, the chart shows a plot per unit.

## Tablet (600 to 900 px wide)

- The side panel starts closed.
- Editors open under the chart, across its width, so the chart keeps its width and axes.

## Touch screens in general

- The legend's pencils are always shown, as there is no hover.
- A tap on a comparison's key brings it forward until tapped again.

## In your own project

The sample project hides Perspective's app bar toggle, which floats over the bottom right of the
page and can cover buttons on a phone. In a project that keeps it, the component lifts its editors'
buttons and the last rows of its lists clear of it.
