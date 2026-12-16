---
title: "Editors"
description: "Where pen settings, chart settings, calculated pens and comparisons open, and how they apply."
---

A pen's settings open from its name in the Pens tab, or from the pencil on its
legend entry (shown on hover and focus with a mouse, always on a touch screen; Tab
from a focused legend entry reaches it too; on a phone from the Pens sheet). **Chart settings** is
at the foot of the View menu. A calculated pen's or a condition's expression opens from its
settings (a new one from **+ Add…** in the Pens tab), comparisons from View > Other
times… or from Chart settings.

- **Where**: on a desktop, a sheet at the left of the chart in the side panel's
  place. With the panel open the chart keeps its size; with it closed the chart
  makes room. Either way no axis and none of the latest values are covered. A
  component from 600 to 900 px wide gets the sheet under the chart, across its
  width, as the side panel is there: the chart keeps its width and plots above it
  (beside the sheet it could be narrow enough to become a plot per unit, and over
  it the sheet hid the edited pen's axis). Under 600 px wide (a phone) the editor
  takes the whole component, with **‹ Chart** to go back.
- **Live**. Style changes apply at once. Confirm a [pen's source](/guide/pen-settings/#source)
  with **Apply** or **Swap sources**, and a calculated pen with **Add** or **Apply**.
  The pen being edited is brought forward on the chart
  and marked in the legend while its settings are open; nothing stays brought
  forward once they close.
- **A pen's settings**: under the pen's name its tag path, or for a calculated pen its
  expression ("= Line1/Flow / 60"); colour and whether it is shown; Show as, with the
  **Line width** (1 to 4 px, 2 unless set) and **Dash** of a line or area (Automatic: solid, or
  dashed and dotted for the second and third pen of one colour), the
  **Bars** settings or the **State colours** of a step lane (kept by the state's
  value, `1234` for a number shown as `1,234`; at most 50 per pen, for states of
  at most 300 characters); name, unit and
  number format (left empty, the pen keeps its own, shown in grey); plot, axis
  (and its **Axis min** and **Axis max**) and its place in the legend; its **Limits**; its expression for a calculated pen; and **Remove
  from chart**. The arrows in the header (or Alt+↑ and Alt+↓) step to the
  previous and next pen in the legend's order without closing.
- **Several pens at once**. In the Pens tab, Ctrl-click a pen's name (Cmd-click
  on macOS) to add it to the selection or remove it. Shift-click selects a range
  in the order shown. Shift-click again to shorten or extend it. On a touch
  screen, tap **Select** and tick the pens. Outside Select mode, a plain click
  opens one pen's settings. **Done** in the selection bar, Escape or a click
  beside the pens clears the selection.
  **Edit N pens** opens a sheet titled "Editing N pens". You can change **Show as**,
  colour, visibility, line width, dash and axis. **Mixed** means the pens that
  support a setting have different values. Only settings you change are applied.
  Pens with individual state colours keep them. Width and dash apply to lines,
  step lines and areas. Read-only charts offer no selection.
- **Chart settings**: plots, comparisons (with Other times…), data point
  markers, the min/max band, notes, alarms and whether a click adds a trace:
  everything that changes how the whole chart is drawn and that the Plots and
  View menus set one click at a time. The time range, zoom and the saved chart's
  actions keep their own controls, as they are things you do, not settings.
- **Keyboard**: the focus stays in the editor (Tab wraps) and the toolbar waits
  while it is open. Escape in a source field cancels a draft first. Escape closes the editor
  and the focus goes back to what opened it
  (the row or legend pencil of the pen last edited).
