---
title: "Features"
description: "Everything PowerChart Ultra does, in one list."
---

- **Tag tree** like a file tree: tag providers, folders and tags with a data
  type icon, the tag's name (as the legend names its pen) with its friendly name
  (the tag's tooltip) in grey beside it, its unit, and a checkbox ticked
  for tags already on the chart. Tick a tag to add it or drag it onto the chart;
  arrow keys move through the tree. Search finds tags by name or path. It starts
  at the configured browse roots and never shows tags outside them. The open folders
  and the search stay as they were while another tab of the side panel shows.
- **Any historian.** Tag pens read through the 8.3 tag history API, so Core,
  SQL Historian, TimescaleDB, Factry and other providers all work. Reads are
  tall and raw: every stored value, not a resampled grid.
- **Aggregation sized to the chart.** When a pen has more points in the range
  than the chart can show, the gateway asks the historian for one slice per
  pixel with its mean, minimum and maximum, drawn as a line with a min/max band.
  Zoom in and the raw points come back.
- **Per-unit axes**, alternating left and right, auto-ranged on the visible pens
  only. An axis of one pen is named after it, with its unit (`Flow (m³/h)`), after a square in
  the pen's colour, as its line has (its title and labels keep the theme's text colour, readable
  whatever the pen's colour); an axis of several pens says its unit with a square in each pen's
  colour. A name too long for the room is shortened as the legend shortens it, and
  where no name fits beside the unit, the axis says its unit. Drag an axis to move it, scroll on it to scale it, or type its
  **Axis min** and **Axis max** under **Place** in the pen's settings. Leave an end empty to keep its value.
  The scale applies when you leave both fields, press Enter, close the editor (including Escape)
  or switch pens. Double-click the axis or choose **Automatic** to reset it. A scale belongs to its plot: with a plot per pen, or plots
  set by hand, scaling one plot's axis leaves the other plots of that unit as they are.
- **Plots**: one plot for every pen, a plot per unit, or a plot per pen, from
  the **Plots** menu in one click. To lay plots out by hand, pick a plot in a
  pen's settings (or drag the pen in the Pens tab onto another plot, or onto
  "new plot", up to 12 plots); the Pens tab lists the pens plot by plot. A fourth unit on one
  plot switches the chart to a plot per unit; a message says so, with **Undo**.
  One plot picked by hand stays one plot with any number of units. Where the
  unit axes side by side would leave too little room to plot (a phone), the
  chart shows a plot per unit and One plot cannot be picked. The Plots menu and
  Chart settings follow the same rule and say the same.
- **Editors beside the chart** (see [Editors](/reference/editors/)): a pen's settings, chart
  settings, a calculated pen and comparisons open in the side panel's place, so
  the chart stays in view and shows every change at once. Step to the previous or
  next pen without closing. On a tablet (600 to 900 px) an editor opens under the
  chart, which keeps its width and axes; on a phone it takes the whole component,
  with a back button to the chart.
- **One time model, one time picker**: the range button says what is shown
  ("Last 8 hours", "Yesterday", "20 Nov, 08:00 to 16:00"). It opens a range
  picker: the quick ranges (your own list, see `quickRanges`) beside From and To
  as a date and a time on a 24-hour clock in the chart's time zone, and a
  calendar of two months (one on a narrow screen, a sheet on a phone). Click the
  first day, then the last: a band previews the range, which runs to the end of
  the last day (shown as `24:00`). **Now** on To makes the range follow the clock
  (Live). A range relative to now (`now-8h`) stays relative when the chart is
  saved or linked, and the picker says so; a typed time beside it (From
  `2026-11-5 8:00` To now) stays that fixed time, written out in full
  (`2026-11-05 08:00:00`); "Relative expression" swaps the date
  and time fields for Grafana-style expressions (`now-6h`, `now-1d/d` for
  yesterday 00:00, `now/w` for this week, `now/d+6h` for today 06:00). The last
  ranges you applied are listed under Recent. Enter applies, Escape cancels.
  By keyboard the calendar and the quick ranges are one Tab stop each: the arrow
  keys move a day or a week (Home and End to the week's Monday and Sunday, Page Up
  and Page Down a month, with Shift a year) and Enter picks; Tab stays in the
  panel until it closes. A From or To that does not read is marked, says why under
  its field (with what an expression is made of), and Apply waits until it reads.
  The quick range that is the range being picked is the one checked. On a phone
  the quick ranges and a custom range are two sections, one open at a time; the
  custom range opens on the range's days.
  Next to the button: back and forward by half the range, zoom out, and Live;
  Lock the span is in the picker (a click on a day then moves the whole range
  there). Live appends new values as they arrive; it never re-queries the
  window, so values on screen do not move.
  Set `liveDelivery: "responsive"` on a chart to send tag changes sooner. It
  groups bursts into at most ten batches per second and advances the chart
  with the new samples. Sample timestamps are preserved, subject to the same
  buffer limits as timed delivery.
- **Readable time axis**: ticks on whole minutes, hours, midnights, Mondays and
  months in the chart's time zone, with the date written where the day changes. A
  tick on the range's very start or end (Yesterday's midnights) is labelled on every
  chart, its label drawn inward. A dashboard tile keeps the row with the date: its
  plots get shorter rather than run under the legend.
- **Zoom and pan**: three toolbar buttons pick what a drag does, box zoom, pan or the range
  brush (the one in use is pressed); Shift-drag pans with box zoom or the brush and zooms a box
  with pan, a middle-button drag always pans, one finger pans (unless the range brush is picked);
  scroll or pinch to zoom, with Back and Reset. Drag a value axis up or
  down to scale it around the point you grabbed, Shift-drag it to move it, and
  double-click it to go back to auto-range.
- **X-trace**: click the chart to pin a trace, Ctrl or Alt-click for more. Each
  pen shows its value in its own unit and number format; boxes never overlap
  and stay at their timestamp while you pan. Hover shows the same readout. The
  trace's time is written in full in its badge on the time axis ("Fri 27 Nov 2026 21:32:18");
  a time inside a box (a bar's period, a comparison's time) in one short form
  ("Fri 27 Nov 21:00").
- **Range brush**: with the brush tool, a drag across the plot marks a span and the chart keeps
  its range. A table under the chart gives every visible pen's statistics over the span, in the
  legend's words with the pen's unit and number format, and a row under the pen for each
  comparison: by default **Min**, **Max**, **Avg** (weighted by time), **Delta** (Last minus
  First), **First** and **Last**; its **Columns** menu adds **Median**, **Std dev**, **LCL**,
  **UCL**, **Sum** and **Count** (of the values stored in the span: their median, standard deviation
  as of a sample, mean minus and plus three standard deviations, total, and how many there are, bad
  ones too; on a live chart each live value as it came, which may be more than the historian keeps)
  and **Beyond** (how long the line is above a Hi or HiHi or below a Lo or LoLo, against
  each level as it was at that moment, with its share of the span and the outermost level passed, as the x-trace names it:
  `12 min (4%), HiHi` (`current Hi` for a tag's limit now on a range reaching further back); the time no level was known, one that follows a pen in a gap of it, said after
  it: `none, no level for 5 min`, and nothing at all when none was known) or takes any away. The pick
  goes with the chart, in its link and saved chart; the view's `brushColumns` prop sets the
  default. The table takes at most about a third of the component's height and scrolls beyond
  that; drag the border between the chart and the table (or focus it and use the arrow keys)
  for another height, kept for that chart in this browser, and double-click it (or press Enter
  on it) to go back.
  Up to six brushes, numbered in the order drawn, each a group in the table with
  **Zoom to** and ×, and **Clear all**; × on a brush's number on the chart removes it too. From
  the keyboard, with the brush picked, Enter on the plot marks a start and Enter again the end.
  The numbers come from the data the chart holds: of a pen read as aggregated slices, Min and Max
  are the slices' own minimum and maximum, Avg weighs the slices' averages and Median is the
  slices' averages' median, and the table says so ("≈ From averages of 1 minute with their min
  and max: zoom in for raw values"); Sum, Std dev, LCL, UCL and Count are left empty there with why (a
  total of averages is no total of the values, averages hide the spread within each slice, and a slice
  does not say how many values it holds). Bad quality
  and gaps are left out of every number but Count (which counts a bad value stored, never a gap), and the
  row says for how long; uncertain values count
  and the row says so. A step lane gives its state at each edge and how often it changed, a pen
  shown as bars per period says to hover a bar. A brush keeps its times while you pan, zoom or go
  Live; one outside the data the chart holds says so, with **Show it**, and one only partly inside
  it gives the numbers of that part and says so. Brushes are a reading,
  like pinned traces: they travel in the address, a link and a saved chart, never mark it
  Changed, and show on every chart of a sync group. A phone picks the brush in the **⋯** menu; a brush's statistics then take the
  legend's place, one brush at a time with ‹ ›. A clean display has no brush.
- **Boolean, string and state pens** as step lanes with the state's text, in
  colours per state set on the gateway, per chart or in a binding. Unset, a
  boolean's True is a deep teal and False grey on every chart, whatever the pen's
  place. A text value of more than 256 characters (a tag's or a binding's) reaches the chart cut, with its
  length and a checksum of the whole (`… (4096 characters, #1a2b3c4d)`), so two
  long values that differ only further on stay two states; an export writes it whole.
- **Show a pen as** a line, step line, area, bars, points or state lane, per pen.
- **Limits** per pen (see [Limits](/reference/limits/)): HiHi, Hi, Lo and LoLo from the tag's alarm
  setpoints (or its engineering range), from a binding, or typed; drawn as lines, a band beyond
  them, or both. Beyond a limit the line takes the limit's colour and the x-trace says "▲ Hi".
- **Bars per period**: a tag pen shown as bars can have one bar per so many minutes, hours,
  days, weeks or months (see below), each the sum, average, median, minimum, maximum or count
  of the values stored in it.
- **Data quality**: bad-quality periods are gaps with a red band, also when a
  long range is aggregated (a slice of only bad samples is a gap, a partly bad
  one is uncertain, however few of its samples are good or bad: a second of a bad
  value in an hour's slice is, while the Core historian's rounding of a whole good
  hour, about a millisecond short, is not); uncertain values are
  marked in the x-trace.
  (A historian whose Count aggregate leaves samples out, as the TimescaleDB
  historian's leaves out bad ones and Good codes below 192, gives such a slice a
  count of 0 beside its numbers: the gateway reads its stored values to tell,
  up to 200,000 of them per pen, and draws a slice it could not tell as uncertain,
  never as empty. The Core historian counts every sample.) A long range's slices
  are read as the historian aggregates them (the Core historian in whole multiples
  of the slice since 1970, the TimescaleDB historian in whole rollups), so a spike
  is drawn in the slice of its own time, at either end of the range too.
  Data point markers appear when points are sparse (or always, or never).
- **Gaps**: a time with nothing stored is a break in the line, the band, the
  markers and a step lane, when the tag says how often it stores. A value that
  does not change is not stored again, and no historian tells that from a time
  nothing was stored (the gateway was down), so the tag's own history settings
  decide, for every historian alike:
  - **Max Time Between Samples** (`historyMaxAge`): a value at least that often;
  - sample mode **Periodic** with a **historical deadband of 0**: every sample at
    the sample rate, also an unchanged one. With a deadband (the default, 0.01)
    an unchanged value is not stored, so the rate says nothing.

  A gap is more than twice that (and at least 10 seconds more): the line stops at
  the last value, the x-trace says "nothing stored since 05:36", and a range with
  nothing stored at all says "No data in this range". Aggregated reads break where
  the empty slices are surely longer than that; a read whose last stored value is
  long before its end (a minute allowed for store and forward) ends on a gap.
  Live values continue the line as they come, however far apart: a value that
  does not change is not sent again. When a pen's values come faster than the
  gateway passes them on (more than 5,000 between two live batches), the chart
  reads the history of the range again a few seconds later for the ones skipped.
  The mark goes only when that read is raw and its stored values reach across
  the whole skipped time; otherwise the pen keeps it and the chart says the
  history does not show that all of them were stored. Live values that come while a
  pen's history is still on its way are kept for it up to 20,000 per pen and 100,000
  per chart; past that they are dropped and read again the same way. A tag with neither setting (on change, or a
  deadband) has no gaps: a long time without a stored value is the value
  holding, drawn as a line between its neighbours (an outage shows only when bad
  quality was stored for it). To have a gap shown for such a tag, give it a Max
  Time Between Samples. Bound pens say it with `gapAfter`.
- **Saved charts** with tags: save, save a copy, rename, share or make
  private, revert, delete with confirmation, and a "Changed" mark. The Charts tab
  groups them by person or by tag, filters on several tags at once, and shows how
  often each chart was opened, so the charts in use and the ones nobody opens stand
  out; the admin role reads the charts nobody opens from the gateway and deletes any chart
  from the list.
- **Favourites**: star any chart you can open, from the chart list or beside the
  chart's title; your starred charts head the Charts tab. Shared charts show how
  many people starred them, and the list sorts by it.
- **URL state**: the whole chart is in the link (after `#pcu=`), so an unsaved
  chart can be shared too.
- **Synchronised charts**: charts with the same `syncGroup` share their time:
  hover, x-traces, range brushes, zoom, pan, Go to now and Live (see [*Synchronised charts*](/integrate/sync/)).
- **Export** to CSV or Excel: every stored point of the pens on screen over the
  visible range, one column per pen with its name and unit, real timestamps.
  The Excel file has a Chart sheet saying what was exported. The configuration's
  export point limit counts every pen in the file, bound and calculated pens too,
  and no one tag read for it (a hidden input of a calculated pen included) may give
  more; an export reads at most 20,000,000 points in all, and at most 100 MB of
  text values in the browser (text pens, bound and calculated ones too; every bound
  pen the file needs, a hidden input of a calculated pen too, counts against both
  before anything is read). In the CSV a number is a number and a text value is quoted text, also
  one that looks like a number (`"001"`). An Excel file with a text value longer
  than the 32,767 characters an Excel cell holds is refused before it is written,
  naming the pen and the time; the CSV keeps the whole value. The Excel file is
  compressed as each sheet is written, so the browser never holds a sheet whole (a
  browser without `CompressionStream` refuses one past 256 MB: export CSV). The gateway
  sends the points in pages of at most 20,000 points and about 8 MiB of value text,
  and refuses an export past 512 MiB of value text (a text value counts its length,
  any other value 16 bytes), naming the range. It works out only the
  calculated pens the file needs (the visible ones and what they use), at most
  20,000,000 calculated values in all. A range that starts after now has nothing
  stored yet: the chart says so and asks the gateway for nothing. The file names
  and calculates its pens as they were when the export started, also when another
  chart is opened while it runs; a switch of the chart's configuration stops it.
- **Calculated pens and conditions**: from the Pens tab's **+ Add…**, an expression in
  Ignition's expression language over other pens, with trend functions of its own
  (`derivative`, `delta`, `previous`, `movingAvg`). Its inputs have names it calls them by
  (`{Flow}`), dragged or clicked into the expression and renamed there too; a hidden input is
  still read. A **condition** is an expression that is true or false: its periods (capsules)
  are a thin lane above the plots with a light shade over them, periods shorter than a minimum
  left out and gaps shorter than a bridge joined.
- **Chain View and Capsule Time**: a condition's capsules shown on their own. Chain View puts them
  end to end, each cut between them a grey band that says how long it is; Capsule Time lays them
  over each other from their start, each in a colour of its own (which you can change). Both from the condition's row in the
  Pens tab or the View menu, with the capsules to show (the last 3 to 20, or those ticked).
- **Period comparison**: the same pens a day, week or year earlier, or from
  earlier starts you give (View > Compare with > Other times…, or the
  `compareTo` prop), up to four at once. Each comparison is the chart's span from
  its start, lined up with the chart's start, drawn in its own dash and a lighter
  shade of the pen's colour, with its own entry in the legend's head and x-trace values.
  An x-trace box says a preset in the legend's words ("1 week earlier") and any
  other by the time of the value it shows ("Sun 22 Nov 18:15"); its tooltip has both.
  Point at a comparison in the legend's head (or tap it, until tapped again) to bring
  its curves and x-trace boxes forward while the others fade. A pen shown as bars per
  period is compared bar for bar: the earlier period's bars, with the same period and
  value, as outlines over the pen's own bars.
- **Alarms and notes**: alarm periods of the pens' tags from an alarm journal,
  and notes. A note is put on a pen at a time (or over a period) and stored in
  that pen's historian as an 8.3 annotation, the same record
  `system.historian.storeAnnotations` writes and `system.historian.queryAnnotations`
  reads: notes written by scripts show on the chart, and notes made on the chart
  are seen by every chart and script. Any historian that keeps annotations works
  (Core, the Mustry TimescaleDB historian, ...). Notes can be changed and deleted
  from the Pens tab (a note moved to another time is stored under a new id, the
  one before removed; when that removal does not happen, or the gateway cannot tell
  in time, the chart says so and keeps both, and the same move again removes the old
  one without storing a third, also from another session and before the historian lists
  the new one; moves of one note are made one at a time, over every configuration, and a
  move of a note another move or a delete took away is refused; a note already at the new
  time with the same text is someone else's and stays). A note the historian keeps no id
  for, or one longer than the chart shows (its text ends in an ellipsis), is shown but
  changed only where it is stored; a change that can no longer be stored (your note
  permissions went meanwhile) keeps its draft and says so. Annotations you bind (batches, shifts, ...) show too. A chart
  shows the newest 1,000 notes of its range over all its pens, those of the range on
  screen first, the margin read around it only filling what they leave; since the historian
  hands over a range's notes as one list, the gateway reads each pen's notes back
  from the range's end in windows sized to how many they hold, and stops once it
  has the newest (or once the historians handed over 50,000 notes in one read): a
  year of notes every minute is not loaded whole. The legend says when some were
  left out, and a zoom or pan to a part whose notes may be among them reads them again. The
  gateway sends at most 1,000 characters of a note's text (the most a chart writes; a longer
  one, from a script, is marked as cut) and at most 2 MB of note text in one answer, the
  newest notes first; a note stored without an id (by a script) is sent with none. Neither
  a cut note nor one without an id is edited on the chart, and the gateway refuses to change or
  remove a note whose stored text is longer than 1,000 characters, with why, also when it grew
  after the chart read it. Notes off (View menu) hides every note, the chart's own and bound
  ones too.
- **Legend** under the chart, naming every pen by its tag path (see [*Legend*](/reference/legend/)).
- **Clean display** for dashboards (`display: "clean"`): only the plot, its
  legend and the hover values. Set `cleanNavigation: true` on a tile to drag
  its time range and Alt-scroll (Option-scroll on a Mac) over the plot to zoom.
  Plain scrolling still moves the page. From the focused plot, Alt with Left
  or Right pans time, Plus or Minus zooms, and Backspace restores the previous
  range. After a pan or zoom, Reset range restores the range from before
  navigation, including Live if it was on. On touch, drag sideways to pan
  and pinch to zoom. Zoom still respects the span lock.
  In a sync group, navigation moves the shared time range. A tile with a range of its own says it at its top
  right ("Last 24 hours"); one that follows a `range` prop leaves that to the
  Time Range component.
- **Mobile**: the side panel becomes a drawer (and starts closed on a screen under
  about 900 px wide), controls wrap, touch pans and pinches. The legend has rows a finger can hit, and a tap on the chart pins a
  trace whose values take the legend's place.
- **Translations**. Add the [English terms](https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/blob/main/docs/translation-terms.txt) you
  want to translate to Ignition's Translation Manager. PowerChart Ultra and
  Time Range follow the Perspective session locale. A translation for `Pens`
  or `Plots` also applies to the same term on the built-in Power Chart.
  Untranslated controls stay in English. Keep placeholders such as `{0}` in
  the translation. You can move them to suit the language. Custom quick range
  labels can be translated too. Pen names, tag paths and saved chart titles
  stay as entered.
- **Light and dark themes** (`theme`), with every colour, the chart's own too, a CSS
  variable you can set from the view (see [*Themes and colours*](/integrate/themes/)).
- **Runtime restrictions**: browse roots, allowed historians, maximum pens,
  range and export size come from the gateway configuration and are checked on
  the gateway for every request. A typed or edited link cannot reach other tags,
  and a path with `*`, `?` or `%` in a folder or tag name (no Ignition name holds
  one) is refused.
