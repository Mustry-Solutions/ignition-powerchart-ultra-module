# PowerChart Ultra

A free, open source trend component for Ignition 8.3 Perspective by
[Mustry Solutions](https://mustrysolutions.com): raw historian data, one time
model, readable axes, script-bound pens, calculated pens, and saved charts you
can share by URL, privately or with roles.

Licensed under the Apache License 2.0. The module is free: no trial, no
activation, no fee per gateway.

![PowerChart Ultra](docs/images/trends.png)

## What it does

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
- **Editors beside the chart** (see [Editors](#editors)): a pen's settings, chart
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
- **Limits** per pen (see [Limits](#limits)): HiHi, Hi, Lo and LoLo from the tag's alarm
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
  hover, x-traces, range brushes, zoom, pan, Go to now and Live (see *Synchronised charts*).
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
- **Legend** under the chart, naming every pen by its tag path (see *Legend*).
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
- **Translations**. Add the [English terms](docs/translation-terms.txt) you
  want to translate to Ignition's Translation Manager. PowerChart Ultra and
  Time Range follow the Perspective session locale. A translation for `Pens`
  or `Plots` also applies to the same term on the built-in Power Chart.
  Untranslated controls stay in English. Keep placeholders such as `{0}` in
  the translation. You can move them to suit the language. Custom quick range
  labels can be translated too. Pen names, tag paths and saved chart titles
  stay as entered.
- **Light and dark themes** (`theme`), with every colour, the chart's own too, a CSS
  variable you can set from the view (see *Themes and colours*).
- **Runtime restrictions**: browse roots, allowed historians, maximum pens,
  range and export size come from the gateway configuration and are checked on
  the gateway for every request. A typed or edited link cannot reach other tags,
  and a path with `*`, `?` or `%` in a folder or tag name (no Ignition name holds
  one) is refused.

## Install

1. Download `PowerChart-Ultra.modl` from the
   [releases](https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/releases)
   and install it under **Platform > System > Modules**. Ignition 8.3.0 or a later
   8.3 release and the Perspective module are required.

   **Ignition 2027 beta:** 8.3 builds do not load on 2027. Separate builds for the
   2027 beta are published as [prereleases](https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/releases),
   named `BETA for Ignition <version>`, with the file `PowerChart-Ultra-ignition-<version>.modl`.
   They are for testing the beta, not for production.
2. Open **Services > PowerChart Ultra** and create a
   configuration named `default`. Pick the database connection for saved charts;
   the tables are created on first use. Everything else has a sensible default.
3. In the Designer, drop **PowerChart Ultra** (palette category *Mustry
   Solutions*) on a view. To open saved charts by link, add a page
   `/trends/:chartId` for that view and bind the component's `chartId` prop to
   the view parameter `chartId` (also add a page `/trends` for new charts).

The sample project (`sample/project`) has these pages ready, plus a read-only
overview trend and a page on a restricted configuration. Each release has it as
`PowerChart-Ultra-Sample-Project-x.y.z.zip`, ready for the gateway's project
import, with the example views (`Trends`, `Timescale`, `Dashboard`, `Overview`,
`Restricted`, `Batches`, `Sync`, `SyncTile` and `TwoCharts`); the repository's
sample also has views only its end-to-end tests use (`Late`, `Limited`, `Listing`, `LongText`,
`OwnRange`, `Pair`, `Pinned`, `Switch` and `Themed`), left out of the ZIP. Copy its `Trends` view into your project to start. Its demo script
creates demo tags, users and history only on a gateway started with the
environment variable `PCU_DEMO=1`, as the dev stack is; on any other gateway it
does nothing, so no demo user with a known password appears.

## Gateway configuration

Each named configuration (**Services > PowerChart Ultra**) has a name of its own: a chart finds
its configuration by name whatever the case, so two names that differ only in case are refused,
and two such configurations already stored (copied in by hand, say) do not run until all but one
are renamed or deleted; the gateway page says so. Each has:

| Setting | Meaning |
|---|---|
| Database connection | Where saved charts are stored. Blank: charts can be explored but not saved. Any database Ignition supports; titles, tags and tag paths outside ASCII need a database whose text columns hold Unicode (see below). |
| Table prefix | Put in front of every table name (`pcu_` gives `pcu_chart`), which is lower case (`Line1_` gives `line1_chart`). A letter, then letters, digits and underscores, at most 20. Each configuration needs its own tables: the tables record which configuration they belong to by its key (the `uuid` in its `resource.json`, which a rename keeps and the gateway page's copy makes new), also while it is disabled, so a renamed configuration keeps them; one that is deleted, or that now names another table prefix, hands them on to the next configuration that uses them (one moved to another connection with the same prefix only once that connection shows its own tables claimed, since two connection names can reach one database). A chart table belongs to one gateway: two gateways on one database need different table prefixes. |
| Admin role | Users with this role open, change and delete every chart, private ones too, also from the Charts tab's list, where they also get a "Not opened in 90 days" filter to clean up with. |
| Roles that may save | Empty: every signed-in user. Anonymous sessions never save. |
| Roles that may share | Empty: everyone who may save. |
| Roles that may add notes | Who may add, change and delete notes (historian annotations on the pens' tags). Empty: everyone who may save. The admin role always may. Other users can still add a note that stays with their chart. |
| Allowed historians | Pens read history only from these historian providers. Empty: all. Live values follow the browse roots, so a realtime tag in the roots still shows live. |
| Tag browser roots | Tag paths such as `[default]Plant`; the browser starts here and pens must be under one of them. Empty: every tag provider but `[System]` (the gateway's own tags), which a chart then neither shows nor reads; name a root under `[System]` to trend those. |
| Excluded tag paths | One absolute provider, folder or tag path per line, such as `[Site]Plant/Diagnostics`. Each path and its descendants are hidden from browsing and search, and cannot be used as pens, including on saved charts. Matches whole path segments regardless of case. An exclusion takes precedence over a browse root. |
| Hide tags without history | Off (the default): the tag browser and search list tags that store no history too, marked `live`; such a tag charts its live values while the chart is open. On: they are left out of the tag browser and search, so operators only find tags with history. A tag whose history settings cannot be read is still listed. Only what is listed changes: such a tag already on a chart, in a saved chart or a link stays and keeps showing live values. A chart's `hideTagsWithoutHistory` prop overrides this setting for that chart, either way (see [Component props](#component-props)): one view can list realtime tags while another lists only tags with history. |
| Maximum pens, range (days), export points | Limits per chart: 1 to 200 pens, 1 to 36,600 days, 1,000 to 20,000,000 points. Empty (the default): 200 pens, no limit on the range (a chart still shows 100 years at most, from 1 February 1970 to 31 December 9999, and the gateway reads no range beyond that), 20,000,000 points per export. |
| State colours | Colours of step-lane states for every chart of this configuration, one per line: a state's value or label, then a colour, such as `Cleaning = #2f6fb0` (case does not matter; `True` and `False` name booleans). States not listed get an automatic colour. A chart can set its own colours per pen, and a binding per state (see [Bound pens](#bound-pens)); a binding's colour wins over the chart's, and the chart's over the configuration's, also when one names the state by its value and the other by its label. |
| Chart Tags | Tags offered for saved charts, one per line, such as `Energy` or `Line 1`: the Save dialog suggests them first and the Charts tab lists them first. At most 200 tags of at most 40 characters each, without commas (a comma separates tags as they are typed). A tag listed twice, in other letters or spacing, is offered once, as first written. Empty: none offered. |
| Users May Create Tags | On (the default): users tag their charts with tags of their own too. Off: only the Chart Tags above; a tag a chart already carries may stay. Checked on the gateway. |
| Alarm journal | Journal for the alarm overlay. Blank: no alarm overlay. The overlay covers ranges up to 31 days and finds alarms that went active up to 7 days before the range (older ones while still active, or when their clear or acknowledgement falls in that week or later), with their clear up to about three months after the range. The journal is read in windows of bounded time, newest first, and a clear after the range is asked for by the alarm's event id, so a chattering alarm does not make one read load weeks of rows; past 50,000 rows the newest alarms are shown and the chart says some were left out. |

The tag browser always omits Ignition's `_types_` definition folder. Browse UDT
instances to find their live and historical member tags.

Changing the database connection or table prefix of a configuration with saved
charts points it at other tables, where none of them are: they stay in the old
tables, and changing back shows them again. The edit drawer shows a warning as
soon as either field differs from the stored one ("Saving switches this
configuration to other tables"), and such a change is stored only when the same
Save has **Switch Chart Storage** ticked (Saved Charts, in the edit drawer only).
Without it, **Save Changes** is refused in one line that points at the warning
("Not saved: 12 saved charts would stop showing. Tick Switch Chart Storage to
switch (see the warning above)."). The box confirms that one Save: it is never kept (the gateway
clears it right after the Save, and the drawer always opens with it clear), and
nothing is remembered between Saves, so a refused or cancelled edit, or another
session, never confirms a later one. The platform shows the refusal as an error
toast; a module cannot change its kind. The platform's form cannot show a field
only when it applies, so the box is always in the edit drawer, with its use in
its description.

The page is built from the platform's own resource components, as Ignition's
built-in pages are: the list with each configuration's status, a create wizard and an
edit drawer with the settings in sections (Limits and Display behind **Show
Advanced** on a new configuration), and a row menu with Edit, Rename,
Duplicate, Test Connection, Disable and Delete. A change applies at once,
without a gateway restart, also to the charts open on it: they keep what is on
screen and take the new limits, state colours and permissions (a chart that no
longer fits is cut, and says so; in a sync group only that chart shows less,
the group keeps its range). Their tag tree starts again and their tags are read
again; a change of what may be read (the roots, the historians, the alarm
journal) also reads their history, bars, comparisons, notes and alarms again,
keeping the chart's pens and settings. A change of the database connection or
table prefix, or a configuration made, removed or renamed, starts those charts
again as a change of their `configuration` prop does.

- **Status**: RUNNING (with the saved chart count, checked in the background
  about every 15 seconds), NO DATABASE (charts can be explored, not saved),
  DISABLED, or FAULTED; click FAULTED for the reason, such as a database
  connection that does not exist or a setting with a mistake.
- **Test Connection** checks the tables now and counts the saved charts.
- **Checked before saving**, on the page and for every other way in: a valid
  name, table prefix, tag browser roots, excluded tag paths and state colours, limits within their
  range, and chart tables of its own (a table prefix another configuration uses
  on the same database is refused, and so is a **Duplicate** of a configuration
  that saves charts, as the copy would share its tables). The refusal says why.
- Lists (roles, historians, roots, state colours) are typed one per line.

Configurations are ordinary 8.3 config resources
(`data/config/resources/core/com.mustrysolutions.powerchartultra/configuration/<name>/`),
so they can be kept in Git and deployed like any other resource, and they have
the platform's REST API at
`/data/api/v1/resources/{list,find,...}/com.mustrysolutions.powerchartultra/configuration`
(lists as JSON arrays, or as text with one entry per line). A configuration
stored with a mistake shows as faulted with the reason, with a warning in the
gateway log: one whose settings break a rule still loads, and a chart that uses it says
why and shows nothing until it is corrected; one whose `config.json` cannot be read at all (a limit that is no
whole number, say) does not run, and keeps the chart table it owns until it can be read again
(also when another configuration has its name but for case). A renamed configuration keeps its chart table,
enabled or disabled, also when its old name is given to a new configuration and when another
configuration reaches the same database through a second connection. Two records with one key (a
configuration folder copied by hand) do not run, and the gateway page says why: delete the copy,
or remove the `uuid` from its `resource.json` so it gets a key of its own. A rename first brings
the configuration's chart table up to date and records its key there, reading the table again at
every rename whatever the gateway found before; while its database does not answer, the rename is
refused with why, and the table stays its own. A table claimed before keys
takes a key only from the configuration of exactly the name it records: while another
configuration has that name but for case, or none has it exactly, no key is written and the rename
that would write it is refused, saying what to rename or delete first.
An upgrade keeps every configuration; a description that the earlier page
kept as an attribute moves to the resource's own description on start, and a configuration
without a key (written by hand) is given one, its chart table kept.

The component's `configuration` prop names the configuration it uses. The gateway
ignores writes to it from the browser, but it trusts bindings: bind it only to
values the browser cannot set (not to a URL or page parameter, nor to a session
property a client script writes), or a user could pick a looser configuration.
When it changes, the chart reads everything again under the new configuration; a
saved chart on screen goes (the chart stays as an unsaved one) unless the view asks for
it through `chartId` or the page's path, and then opens again under the new one.

### Tag read permissions

A tag's own read permissions in Ignition (the security levels of its Read Permissions) apply to
everything a chart shows of it, on top of the configuration's browse roots and historians. A
session whose security levels do not meet them (Perspective's: Public, Authenticated, the user's
roles, the security zones) gets no history, bars, export, notes, alarms, live values or tag info
of the tag, and the tag browser and search do not list it. Its pen says "Your security levels do
not allow reading this tag", nothing more. The historians do not check read permissions, so the
gateway does: it reads the tag under the session's security levels before each read and again
right before the answer goes out, under the levels the session holds then, and an answer goes out
only while the session still holds the levels that last read was made under (a sign-in or
sign-out in between refuses it). Bars wait for all their pens, so their tags are read again once
all are in: a pen whose permissions were tightened while another was slow sends nothing. Live
values are checked as each one comes and again right before each batch goes out (a batch whose
check was read under levels the session no longer holds, or that would go out after a sign-in or
sign-out or a switch or change of the configuration that no longer allows its tags, is dropped, and
the chart subscribes again and reads its range); browse and search check what they found once more right before they answer. A note
is added, changed, moved or removed only once its place with the tag's historian is taken and the tag is read
again after it: permissions tightened while the note waited for that place store nothing. A tag that no longer exists has no permissions left to check: its stored
history stays readable within the roots.

A read is allowed only when the tag's provider answered. The gateway asks the provider for the
tag's name under the session's levels (not its value, which is bad whenever a device is down), so
a tag on a remote tag provider whose gateway is not connected is refused while the provider is
unavailable, with why: "The tag provider could not say whether your security levels allow reading
this tag (Bad_NotConnected)". Its history is not shown even though the historian could still read
it.

### Tables

`<prefix>chart` holds one row per saved chart: id, owner (identity provider and user
name), title, folder (charts saved before tags; see below), visibility (`private`,
`everyone`, `roles`), the roles it is shared with, the chart state as JSON, created and
updated times, the last editor, a revision, a deletion time, its tags (a JSON array of
text) and who deleted it (`deleted_by_key`: a SHA-256 of the identity provider and user name, so
"deleted by you" matches both; empty on a chart deleted before it). Its index
`<prefix>chart_del` on `(deleted_at)` serves **Recently deleted**: made with a new table, and for a
table from before by the store's own check of its tables (the first after the upgrade: as the gateway
starts, for an enabled configuration whose status or charts check them, else its first use or Test
Connection), with plain SQL given up after 10 s (on PostgreSQL its lock after 2 s); not on SQLite,
where the log says once that it is missing. A failure is logged once, naming the index, and tried
again at the next check; the list works without it. Every table and index name fits 30 bytes with
the longest prefix (20 characters), as an Oracle before 12.2 needs. A chart without tags (saved before tags came) shows its folder as its one tag; once
it is saved again its tags are written and its folder is left as it was. Deleted charts stay as tombstones so a
link to one says "deleted". Columns are only ever added on upgrade (through
Ignition's `DBTableSchema`), never dropped, so an upgrade keeps every chart.

`<prefix>favourite` holds one row per user and starred chart: a key made from
the user (identity provider and user name) and the chart id, the identity provider
(in the `user_source` column), user name, chart id and when it was starred. A configuration's stars are in its own
tables, like its charts. The table is created on the first start of a version
that has favourites; existing charts are untouched. If the database account may
not create it, saved charts keep working: favourites say they are unavailable
and why, the configuration's status shows it, and the table is made once it can
be (Test Connection, or a use a minute later). A star is matched to its user
exactly, case and all, as a chart's owner is, also on a database that compares
text without case.

`<prefix>chart_view` counts how often charts are opened: one row per chart, day (UTC) and
viewer, with that day's opens and the last one's time. A viewer is a keyed code (HMAC-SHA-256)
of the identity provider and user name, never the name itself; all anonymous sessions together are
one viewer, `anonymous`. The key is made at random on the gateway's first start with this version and
kept in `data/config/local/com.mustrysolutions.powerchartultra/viewer-key`, outside the chart
database, so the codes in the table cannot be matched to names without the gateway's own file
(lose it and the people are counted afresh; the opens stay). The file is readable by the gateway's
own user only: with POSIX permissions where the file system has them, else (Windows) an access list
of its owner alone, nothing inherited from its folder; a file there from before that others could read
is made so before it is used, said at warn; where neither can be set, the log says so. Rows older than
400 days are removed once a day per table, after an open was counted, in a turn of their own on the
counting threads (never inside a count): a day of rows a statement, seven days a turn, the rest in the
next turns, so a backlog catches up in steps; the day is taken as done only once none is left, and a
removal that failed is tried again an hour later. That turn is the database's own counting turn: its
opens queued meanwhile wait behind it, while other databases' opens are counted beside it. Each of the
seven days takes two statements (finding the oldest day, then removing it), each given up after 10
seconds, so a turn holds the database's counting for 140 seconds at most. A table nobody opens charts of
keeps its older rows until the next open. One row without a chart records when the table started
counting, written by the first open counted or the first read that needs it, and never later than
an open counted (an open from before a read wrote it moves it back), so a chart is not called unused
for days nobody counted. Its start and the table's own id (a random id written with it) are read by
every request that tells or decides on them, never kept: the list and a chart's usage read them on the
same connection as their counts, the clean-up on its own, and an open is counted in the table whose id
was read beside its chart, on the same connection. That read is given one second as its statement
timeout: a table locked meanwhile (a removal of old rows that took a table lock) holds a chart's open up
by about a second at most where the driver honours the timeout (one that does not can hold it until the
request's deadline), and the open is then not counted but remembered as lost (once the gateway has read
the table's id since it started: right after a restart, before any open or list read it, such an open is
lost without being remembered). Every open whose read fails so while the table is there is lost so,
the second as the first, never counted without the id a clean-up asks by. A failed read also has the
table checked again: not on a timer, but by the next open whose read fails a minute or more later (or the
next open counted), on the counting threads, so one dropped meanwhile is made again then. So a connection of the same name set to another
database counts from that database's start and counts its opens there, and a table wiped or made again
counts its 30 days again.

Opens that could not be counted (the table could not be written, or its counting queue was full) are
remembered, once the gateway knows the table's id (read by an open or a list of it since the gateway
started; an open lost before that is not remembered), in two more rows without a chart, written together by the next open counted (both or
neither; one found without the other, as an earlier version could leave it, is taken as opens lost from
its time on, or up to it), and meanwhile in the gateway's memory: one entry per table, the first and the
latest open lost, those whose latest is 91 days old forgotten as another open is lost, and at most
1,000 tables, past which the one lost from longest ago is forgotten. Opens still waiting 2 s into a shutdown are
dropped and forgotten with the rest of the gateway's memory. That is best effort: a restart forgets the
opens lost that no open counted since wrote to the table's rows, and the clean-up list then cannot warn
of them. A clean-up list warns of the opens lost it knows of, and Restore, for 30 days, is the way back
from a delete that should not have been made.

Opens are counted on four threads of the module's own, one count of a
database at a time (a database as its connection's URL, brought to one form (the scheme, the hosts in
lower case with their ports, the database; never a user, password or other option), catalog and schema
name it, learned when the store checks its tables, and kept only as a SHA-256 hash: for fairness only, a
URL in another form only gives a database another turn) and the databases in turn, each database with a queue of 250 (1,000 over the
gateway): a chart database that is slow or hangs holds one counting thread at most and loses only the
opens of its own tables, and the other databases keep counting. What the gateway knows of a table's
opens beyond its rows (the opens lost, the counts waiting, its last removal) is kept by the table's own
id: a random id the table holds in the row that records when it started counting, written with it and
never changed. A connection renamed, made again, set to another
address of the same database or with its options changed reaches the same table and so the same id,
and a configuration that takes the table over keeps the warning; another
database, or another table of the same name, has another id. A table wiped or made again gets a new
one, and so does a table emptied in place: the next count finds its row gone, writes a new one and
counts from then, and the opens still waiting for the table as it was are remembered as lost for it,
never counted into the table there now. An open waiting to be counted keeps the id of the table it was
for: when the connection it is written with reaches another table by then (the id read on that
connection itself) (set to another database meanwhile), it is written nowhere and remembered as lost
for the table it was for. Nothing derived from a connection's URL is kept for it, so no password
reaches the log. An open of a table without an id yet (no open counted there, nor a read that needed its
start) is counted without waiting under one: that table starts counting no earlier than this open, so
no clean-up asks of it.
The minute an open is counted once in is kept by the connection's name and table. The viewer key is
the gateway's own: on a redundant pair the backup has its own key, so after a failover a person is
counted as another viewer, and it knows only the opens it lost itself and those the table's rows
hold. Each list reads its open counts on two threads of the module's own, at most one read of a
database at a time (the database as the counting names it). A list or a chart's opens that would read a
database's counts while another read of them runs is refused at once: the list shows no new counts this
time, and the Charts tab and a chart's opens dialog read them again after about 3, 10 and 30 seconds
(each with up to a second more at random, so lists that met one busy read do not ask together). While
those reads again are still to come, the Charts tab keeps the counts, the counting start and the sort it
already showed, and says the counts are being read already only once the last of them is busy too (a
first list without counts says it at once and lists by name meanwhile); each row's ⋯ > **Usage…** still
opens the chart's opens per week, read on their own. A list's own read of its counts takes up to its
budget, about 5 seconds, and a clean-up list's up to 30 seconds: a slow chart database holds one of
these threads at most, and the other databases' counts are left alone. The clean-up list and a delete
from it wait for another read twice, 0.3 seconds each, before they say the counts are busy. The
table has two indexes, `<prefix>view_day` on `(chart_id, view_day)` for the counts and
`<prefix>view_days` on `(view_day)` for the daily removal (whose statement gives up after 10 s), made
with plain SQL in the same setup as the table, while it is new and empty. A table that exists
without them gets them after an open was counted, on a counting thread in a turn of their own after
that count left its queue, outside the store's table checks, so no chart action waits for them nor is a
count held in hand for them; the database's other counts do wait in their queue while one is built (on
PostgreSQL `CREATE INDEX` holds writes to the table while it builds: a lock waited for 2 s at most,
the statement given up after 10 s). A failure is logged once, naming the index that failed, and tried
again an hour later, and the counts work without them. On SQLite, where building one would hold every chart write, they are not
built: the log says once that they are missing. Like the favourites, the table is made
when the store's tables are first checked (as the gateway starts, the first use, or Test Connection); if it cannot be,
charts work as before, the Charts tab says why it shows no counts, the configuration's status says why
(as for favourites), and it is tried again when an
open is counted a minute or more later (a list and a chart's opens per week never wait for that
try; Test Connection tries at once). A count that fails as one would on a table that is gone
(dropped, or a SQLite database made again to get the indexes) has the table checked again, and made
again with its indexes when it is missing, by a count a minute later; it then counts from that time.

Text columns take the types of the connection's database translator: on SQL Server
`NVARCHAR(255)` and `NVARCHAR(MAX)` (Unicode, whatever the database's collation), on
PostgreSQL and MySQL `VARCHAR(255)` and `TEXT`, on Oracle `VARCHAR2(255)` and `NCLOB`. Those
`VARCHAR` columns hold what the database's character set holds: a title, tag or tag path
outside it (`Débit`, `流量`) is stored as `?` or refused. Use a Unicode database (PostgreSQL `UTF8`, MySQL
and MariaDB `utf8mb4`, Oracle `AL32UTF8`). Checked on PostgreSQL (UTF8), H2 and SQLite.

## Saved charts and sharing

- A chart belongs to the Perspective session user: the name of the identity
  provider the session signed in through, plus the user name. Renaming an identity
  provider leaves its users' charts with the old name: they no longer show as theirs
  (an admin still manages them).
- When sharing with roles, the dialog offers the roles of the user source behind
  the identity provider: the user source of the same name, else the one an internal
  identity provider names. An identity provider without one (OpenID Connect, SAML)
  says so in the dialog, and the roles are typed; so does a user source that has not
  listed its roles within 10 seconds.
- Visibility is private, everyone (anonymous sessions included), or specific
  roles. Owners edit, rename, share and delete their charts; the admin role
  manages every chart. Roles match by name, whatever user source the session
  signed in through, so give roles from different user sources different names
  when they must not see each other's charts. Which roles a chart is shared with
  is told only to who may change it (its owner, the admin role); anyone else who
  opens it sees that it is shared with roles.
- A title has at most 200 characters, and at most 255 bytes as
  stored (so fewer with accented letters or symbols). A chart has at most 10 tags of
  at most 40 characters each; two that differ only in case are one tag, spelt as the
  configuration's Chart Tags spell it, else as first typed. A chart's state is at most
  60 kB as stored: many chart notes or many long tag paths make it grow. A chart
  keeps at most 500 notes of its own: the note editor adds no more, and Save and
  Save a copy refuse a chart with more and say how many to remove in the notes list.
  A saved chart or a link with more (made before this limit, or by hand) opens with
  all of them (up to 5,000) and says so, so no note is lost by opening and saving it.
- A save, rename or share the gateway made but that you can no longer open (your
  roles or the configuration changed meanwhile) shows nothing of that chart: a new
  chart stays unsaved, and the saved chart on screen stays as an unsaved chart. A
  toast says it was done.
- A save, rename, share, delete or star, or a note added, changed or removed, that
  the browser stopped waiting for may still have been made: it says so and where to
  look (the Charts tab, the notes list) before you try again, and reads that list again.
- Anyone who can open a chart can **Save a copy** of it as their own.
- A link to a chart that cannot be opened says why (no access, deleted, does
  not exist) and never shows its title.
- When the gateway lists fewer charts than there are, the Charts tab says so: its
  filter looks in the charts listed only, and a chart's link opens another (its
  star then keeps it under Favourites).
- The Charts list reads the charts the user may see newest first, 500 at a time,
  keeps only those it may list, and stops once it has more than it lists (or at the
  request's deadline; a change of the user's roles or of the configuration meanwhile
  makes it ask again). It then reads their star counts and their rows again in
  statements of at most 1,000 charts each, so it works on every database Ignition
  supports (SQL Server takes 2,100 parameters in one statement). Tested with 5,000
  saved charts in one configuration: a user who sees 4,000 of them gets the list in
  0.4 to 2 s (an answer of about 1.7 MB) on the dev stack. It lists 5,000 charts at
  most: a user who may see more gets the 5,000 saved last, and the list says that
  some were left out. A chart saved while the list is read moves to the newest, ahead
  of where the list is: once the list has read more than 500, it reads the charts
  saved since two minutes before it started once more, so such a chart is not left out.
- The list, and a chart you open, tell each chart as it was when the gateway last read
  its row for that request, under your access at that moment. A change of its sharing
  (or a delete) saved after that read applies from your next request: the next list,
  or opening the chart again. Reading the rows again before answering would only move
  that moment, not close the gap.
- A copied link carries the chart as shown: its pens (tag paths), range, chart
  notes, pinned x-traces and range brushes travel in the link itself (the traces and brushes
  also for a saved chart left as saved, though they never mark it Changed), so sharing a link shares that, also for a
  private chart. The recipient's every read is still checked against their own
  access. A link holds only that chart's state, not another chart's on the page.
  A second chart on a saved chart's page (one that does not own the page's path)
  keeps that page in its link and its own saved chart in its own entry
  (`#side=...`), also when its `chartId` binding asks for that chart; the
  recipient's chart opens it, with its access checked, whatever their own
  binding asks for, also when that binding comes after the link opened: the
  link's chart stays while its entry is the chart's, until the user shows
  another chart there. A link of a chart that is not saved is marked so (`new`
  in its entry): it opens as an unsaved chart, never on a saved chart the
  recipient's page or `chartId` names, so Save makes a new chart of it, and it
  opens also when the recipient may not read their own chart there.
- Another chart on screen (opened, from a link, New, or browser Back and
  Forward) closes the pen editor, the calculated pen editor with its draft, the
  comparisons and chart settings, and the dialogs of the chart before.

### Tags and the Charts tab

- A chart carries up to 10 tags, set in the Save, Save a copy and Rename dialogs: type a tag
  and press Enter or a comma (a full-width or ideographic comma from an input method too, as it is
  committed), or pick a suggestion (the configuration's Chart Tags first, then
  the tags in use, only those a save would take: a tag from before, too long or with a comma, stays
  on its chart but is not suggested); Backspace takes the last one off. When the configuration does not let users
  create tags (**Users May Create Tags** off), only its own can be picked, and the dialog says so;
  Enter then picks the suggestion that is the tag typed (ignoring case and white space), else the
  first. Either way a chart keeps its own tags when it is saved again, also those that are not the
  configuration's (a folder's from before, one with a comma), and **Rename** lists a tag of the chart
  taken off under **This chart's tags**, so it can be put back as it was. The tags to pick are one stop
  of the Tab key: the arrow keys, Home and End move in them, and Enter or Space picks one and moves the
  focus to the next (to the input when the pick took a typed text away).
  A typed tag the rules refuse stops the save, and the dialog says why. **Save a copy** starts
  with the chart's tags and says which it left out (those the configuration no longer allows).
- **Group** the list by **Person** (the default: Favourites, then **My charts**, then under
  **Shared with me** (for the admin role **Other people's charts**) one heading per owner, each
  owner once, headed by the owner's display name as stored with their most recently saved chart), by **Tag** (a heading per tag, the configuration's first, a chart
  under each of its tags, the untagged last) or not at all. **Sort** by **Name**, **Most viewed**
  (opens in the last 30 days), **Most starred** or **Least used** (never opened first, then by when
  last opened). The browser keeps both choices. While the open counts cannot be read (the list says
  why), **Most viewed** and **Least used** are disabled with that reason and the list is sorted by name.
  A chart whose counts are not known while they are read again (saved or shared meanwhile) shows no
  count and comes last in both, by name.
  A group shows its first 20 charts (**Show more** for 200 more at a time, the focus moving to the first of them), **My charts**, the ungrouped list and
  the admins' clean-up list (in the gateway's order) too, and grouped by person or tag the first 30 groups show (**Show more groups** for 30 more), so thousands of charts with many tags each
  stay quick; the list follows the text filter once typing pauses.
- Grouped by **Person**, each heading opens and closes its charts (the chevron and name; **My charts**
  too) and says how many charts it holds, "1 of 2" while a filter leaves some out (a filter never
  opens a closed group). A person's ⋯ has **Hide <name>**: their charts leave the list and their
  heading moves to **Hidden people (n)** at the end of the people, above Recently deleted, closed
  until you open it; there each hidden person is a closed, dimmed group that opens in place, and ⋯ >
  **Show <name>** brings them back. A line says "<name> hidden" with **Undo**, and the focus moves to
  the next heading. **My charts** cannot be hidden. With a filter, the heading says how many hidden
  charts match ("Hidden people (2) · 3 match"), "None match." says when only hidden charts do (its
  link opens the section), and a tag above the list counts only the charts the list shows. Hiding
  applies in the Person grouping only: grouped by tag or not at all, everyone shows. Favourites always
  show, a hidden person's starred chart too; the chart on screen stays marked as current inside Hidden
  people; the admins' clean-up list ignores hiding; hidden people do not count towards the 30 groups
  shown. The browser keeps who is hidden and which groups are closed per configuration and signed-in
  user (an anonymous session its own), as a code per person the gateway gives each viewer
  (`personKey`, never a name), and forgets people no longer listed.
- Click tags above the list, or a tag in a chart's row, to show only the charts that carry all of
  them; each tag counts the charts it would show picked (favourites the list does not hold too),
  within the text typed and the tags picked already. A picked tag stays (with 0) while no chart
  listed carries it, so it can be taken off again. The first 12 tags show, the rest behind
  **more**: the tags of charts listed first (the configuration's own first, then the most used),
  those no chart listed carries after them. The text filter looks in titles, tags and owners; **Clear
  filters** takes off the tags, the text and the admins' clean-up. The refresh button beside it
  reads the list again. A tag typed with a no-break space or another kind of white space is the
  same tag as one typed with a space.
- Each row has two lines. The first: whether the chart is private (a lock), shared with roles
  (people) or with everyone (a globe), its title (a long one cut in the middle), then its star and ⋯ at
  the same place on every row. The second, under the title: the owner when the list is grouped by tag
  or not at all, the chart's tags on one line (those that do not fit as "+n", all of them in its
  tooltip), and how often it was opened in the last 30 days ("6 opens", left out at 0; today and the 29 days before, UTC dates; its tooltip says by how many people and when it was last opened, read for each chart from its
  newest day of opens). Click the count, or **Usage…** in
  the row's ⋯ or the chart menu, for its opens per week over the last 26 weeks, the number of people, when it
  was last opened, made and by whom. Tap a week's bar for its counts, or focus the weeks (one tab
  stop) and move between them with the arrow keys, Home and End. Opens are counted per day. A person is kept as a keyed code,
  so the count of people is known but not who they are. An open is each time a saved chart is put
  on screen from the gateway: from the Charts tab, by its link, by browser Back and Forward or by the
  view's `chartId`, counted once the chart has gone to the browser, at most once a minute per person
  and chart. **Revert to saved** is not an open: it puts back the saved state the browser holds already,
  of a chart counted when it was opened, and asks the gateway nothing. A saved
  chart left on screen in a visible tab, such as a display left open, sends a daily open about once an
  hour; a tab in the background sends none, so a chart nobody looks at becomes unused, and a tab shown
  again after its hour has passed sends one then, never one for each hour it was hidden (an hour after
  it was opened, or after the last daily open was answered or failed, and up to 10 minutes more at random,
  so sessions spread out), on a clock no change of the workstation's time moves. The gateway counts at most
  one daily open per person, chart and UTC day (by its own clock) when such a request reaches it, and
  answers it as any open: the browser is never told whether it counted. After a restart the person's row
  of that day decides. So a lost answer counts nothing twice and a workstation clock set wrong skips no
  day, and a display that keeps reaching the gateway is never a chart nobody opens. All anonymous sessions
  together are one person, so a wall of anonymous displays counts once a chart and day. The daily open also checks that the user may still open the
  chart: a display of a chart deleted or no longer shared with its user says so and keeps what it shows
  as an unsaved chart within about an hour. A chart opened in the Designer is never counted. The
  same person opening the same chart again in the same minute of the clock (UTC, by when its answer
  went) counts once, whatever order the two requests reach the gateway in (a chart of the same id in
  another configuration's table is another chart); the first open of a new day always counts. All anonymous sessions
  together count as one person, but each session's minute is its own: two anonymous sessions
  opening a chart in the same minute count two opens by one person. An open that could not be counted (the counting
  queue full, or its write failed) is lost and leaves the minute free for the next. Opens are
  counted from this version on: a chart's opens dialog (⋯ > **Usage…**) says since when, and for a chart
  not opened it says "not opened since" that day, or the first of the 400 days kept when later. When the
  gateway cannot read or write when the table started counting (its marker row, for example for a
  database user without the right to insert), the list and the dialog show no counts and say why,
  never a day guessed, and the clean-up is not offered.
- A row's ⋯, on every device, has **Copy link to chart** (the saved chart, for whoever may open it)
  and **Usage…** for everyone, and for the chart's owner and the admin role **Rename…**, **Share…** and
  **Delete** (last; for the admin role "Delete <owner>'s chart"). Rename and Share from a row change
  that chart as the list showed it (a chart saved since is a conflict), also when another chart is on
  screen. From the keyboard, Enter or Space opens it on its first item, the arrow keys, Home and End
  move, Escape closes it and gives the focus back to ⋯; on a phone it opens as a sheet naming the chart.
- The owner of a chart and the admin role delete it from its row, after a confirmation naming
  that row's chart (at the revision the list showed: a chart saved since is not deleted); the
  chart on screen deleted from its row is deleted as the chart menu's **Delete** does, and what is
  on screen stays as an unsaved chart. The dialog closes once another chart or configuration is on
  screen, or once the view turns read-only. When the confirmation closes,
  cancelled, the focus goes back to that row's ⋯; done, the chart's rows are gone at once (from
  the list, the clean-up list and Favourites) and the focus goes to the next row, or to the filter box
  when there is none, never to a control about to go or to the toolbar. The toast that says a chart was deleted has **Undo**
  (and says the chart is also in Recently deleted for 30 days, as the toast lasts 8 seconds), also when another
  chart was opened before the delete was answered. Undo restores that deletion and nothing more: it
  asks for no chart and replaces nothing on screen. When the deleted chart was on screen (deleted
  with the chart menu's Delete or from its row, at whatever revision the row showed) and the unsaved
  copy the delete left is still there (no other chart asked for or shown), that copy becomes the
  restored chart again, edits made before or after the delete kept, marked Changed when they differ
  from it as stored; otherwise it says to open it from the Charts tab. It is not offered, or refused
  when clicked, once the view is read-only. **Restore** in Recently deleted does not attach an unsaved
  copy on screen, only Undo does: open the restored chart from the list.
- **Recently deleted**, at the bottom of the Charts tab (also under the admins' clean-up list),
  lists the charts deleted in the last 30 days (a user's own; every one for the admin role), the
  last deleted first; its heading says how many there are while it is closed, and "Reading…" when it
  is opened before they came; it stays shown, and is read again, when the list of charts fails. It
  reads 500 at a time, with **Show more** for the next 500; a list read
  again (after a delete, a restore or the refresh button) reads as many as it shows when it is
  answered, so a page **Show more** added meanwhile stays; **Show more** asked while the list is read
  again waits for it, then reads on after the row it ends with, so a row that moved meanwhile is
  neither skipped nor shown twice. A restore forgets who deleted the chart. Each row says
  when it was deleted and by whom: "you" for your own delete (the same identity provider and user
  name), the user name to the admin role, "an admin" to anyone else; to the owner of a chart deleted
  before who deleted it was kept, "you or an admin". **Restore**
  brings back the deletion the row shows (a chart deleted again or changed since is not restored)
  whole: its state, tags, sharing and stars, a new revision (so a dialog still open on the old one is
  refused). A restore counts as a save: the chart is saved then by the one who restored it, which
  keeps it off the clean-up list for 90 days. The owner restores while they may save charts; the
  admin role restores any. A chart deleted longer ago is no longer offered, and a restore that
  reaches the gateway past its 30 days is refused. Deleting only marks the chart's row deleted:
  **Restore** is offered for 30 days, and after that the row stays in the database (the module never
  removes it). Each row says until when, with the time ("Restorable until Sun 10 Jan 2027 09:00", the
  UTC offset added when that time happens twice as the clocks go back); once that passes (the panel
  left open overnight), its **Restore** is disabled with why. The browser counts down what the gateway's
  clock said was left when each page of the list was read, on its own monotonic clock, so a computer
  clock running ahead or behind changes nothing. Recently deleted opened again 5 minutes or more after it
  was read is read again, unless a read of it, or a page of **Show more**, is on its way. On a read-only view **Restore** shows disabled, with "Read only here". The gateway
  still decides every restore. Restored from the keyboard, the focus moves to the next row's **Restore**, else the
  one before, else the heading.
- The admin role sees the charts of everyone, private ones marked with a lock, as far as the list
  holds them (the newest 5,000; the list says when it holds fewer than there are). Its **Not
  opened in 90 days** filter reads from the gateway the charts made more than 90 days ago that
  nobody opened or saved since, the least recently opened first, then the oldest made (at most
  5,000; it says when there are more). It is one list in that order, without favourites or groups,
  each row with its owner, when it was last opened (or "Never opened since" the day counting
  started or the first of the 400 days of opens kept, whichever is later) and when it was last saved; a chart whose open still waits to be counted is left out (it
  was opened). It is read again with the list (also when the list fails, and its own answer is shown
  whatever the list or the favourites came to), by the refresh button once the list answered, and after
  each delete.
  It is offered once opens have been counted for 30 days, by the gateway's clock (the list says whether
  it is offered yet, so a workstation's clock never decides it): before that it is unavailable and a line
  under the filters says from when. From 30 to 90 days it reads **Not opened since** the day counting started, and charts
  made before then; while it is on, the chip says the cut-off the clean-up list was read for. It
  cannot be turned on, with why, when the gateway cannot say since when it counts (the list's counts
  failing alone do not keep it off: that start is read on its own first, or taken as last read); once on, it
  stays on (and its chip can turn it off) until the user turns it off, counting is too young or the
  role is gone, whatever a list says of its counts; a change of the configuration taken in place, or
  the side panel closed, puts it away too. A chart deleted from it, from whichever list, or with the
  chart menu's **Delete** while the clean-up list shown lists it,
  carries the time the clean-up list was read for. When the gateway knows of opens lost since its
  cut-off (see above: a restart may forget them), a warning above the list, and in the dialog of a delete
  from it, says "Some opens since <date> could not be counted; this chart may have been opened": a
  warning only, the delete asks no more than any other. Opening a chart, also as the admin, takes it off
  the list when the list is read again. The checks at a delete from the list are best effort, with
  **Recently deleted** as the way back: a delete is refused when someone else opened the chart after the
  list was read (counted, or waiting to be counted: "This chart was opened since the list was read"; the
  admin's own opens, to look at it first, do not count), or when that cannot be read. It is refused too
  when the opens the list was built from are gone ("Opens are counted afresh since the list was read":
  the opens table was wiped or made again since, so it counts from later than the list allowed); the
  list is then read again. The list and a delete from it each decide on what they read of the table
  themselves, never on what another request read meanwhile. A delete from the list without the clean-up
  shown is decided by the admin role alone. The gateway refuses the list too while opens have been
  counted for less than 30 days, and says from when it can be read. The clean-up list, and a delete
  from it as it reads when counting started and whether the chart was opened since, are read on the
  threads of the lists' counts, one read of a chart database at a time, within 30 s; past it, or while
  that database's counts are being read, the chart says the chart database is busy or did not answer in
  time and nothing is deleted.

### Favourites

- Any signed-in user stars a chart they can open (their own, or one shared with
  everyone or with one of their roles) with the star at the end of its row in
  the Charts tab, or the star beside the open chart's title. Starring changes
  nothing of the chart, so it needs no save role. Anonymous sessions cannot star;
  their star says "Sign in to star charts".
- **Favourites** is the first section of the Charts tab: the starred charts in
  the list's order, each with its owner under the title, then the stars whose
  chart can no longer be opened.
- A shared chart shows how many people starred it, in the list and beside its
  title; **Most starred** sorts the list by it. Only a count: never who. A
  private chart shows no count.
- A star stays when its chart is deleted, made private or no longer shared with
  your roles. It then says why ("Removed chart", "No access") without the
  chart's title, with when it was starred (and, for a removed chart, when it was
  deleted), until you take the star off. **Clear removed (N)** under them takes the
  stars of charts that can no longer be restored (not there, or deleted more than 30 days ago, as the
  gateway decides by its own clock) off at once; the star of a chart deleted lately stays, as a restore brings the
  chart back with every star, and a star without access stays, as its chart
  may be shared with you again. Deleting a chart keeps its row as
  a tombstone, so its stars can say "removed" rather than vanish without a word;
  a chart shared again is back in your favourites as it was. A delete takes no
  star off, the deleting user's neither, so a restored chart is back in everyone's
  favourites with its stars.
- A star shows what was asked at once, faint and pulsing until the gateway has stored it. One the
  gateway refuses goes back as it was and says **Not saved** beside it (why in its tooltip and a
  message). Perspective sends a click a few milliseconds later, so a reload right after it could
  drop the request: a star change not yet answered is kept in the tab (session storage, for two
  minutes) and sent again by the chart that starts next, for the same user and configuration.
- Long titles take two lines in the Charts tab; a longer one is cut in its middle, so titles that
  differ only at their end ("... Reactor A", "... Reactor B") stay apart (the whole title is in its
  tooltip). The open chart's title, cut short, shows whole on a click or tap, and in its tooltip.
- A saved chart that someone else deletes, or stops sharing with you, while you have it open says
  so as a link to it would ("This chart was deleted."), and what is on screen stays as an unsaved
  chart that Save keeps as a new one. The chart learns it from the chart list (opening or refreshing
  the Charts tab), a save, rename, share or star, and from one read of that chart when its window
  gets the focus back (at most every 30 seconds). It does not poll.
- At most 500 favourites per user and configuration.
- A save, rename, share, delete or star the gateway stored is answered as done, also when the
  configuration or your access changed right after, or the reads that complete its answer (its
  star, its count) did not finish in time (the chart then says what you may still do with it; a
  chart you may no longer read is answered by its id alone). One the gateway did not finish storing
  in time says that it may still have been saved: look in the Charts tab before saving again, so the
  chart is not saved twice. A write the chart database made is answered as made, also when closing
  its connection fails afterwards (that failure is in the gateway log). A note stored or removed is
  answered so too, also when the component switched to another configuration meanwhile, and one its
  historian did not finish in time says that it may still have been made: look at the notes list
  before you try again.
- A chart's owner name is kept to 255 characters; a username or identity provider name longer
  than that cannot save or star charts, and is told why.
- Every check runs on the gateway. The browser only hides buttons that would be
  refused.

## Legend

The legend sits under the time axis, across the plot. It holds no values and no
time: values are in the x-trace boxes (and, on a phone, in the readout of a
pinned trace), the time is the trace's badge on the time axis. Its size depends
only on the pens and the width, so pointing at the chart or live data never
moves it.

**Labels.** A tag pen is named by its tag path, not its tooltip: real tags are
often called `PV`, `SP` or `OUT`. The folders every pen shares are said once, at
the left of the legend's head (`[default]Plant/Area2/`); each pen shows the rest
(`Line1/Mixer/TIC101/PV`). The prefix always leaves a pen its tag name and folder.
Where a label does not fit, whole folders are left out from the start of the path,
one at a time, each run written `…` (`Line1/…/TIC101/PV`): first those that need not
stay, then, in a very narrow legend, the tag's folder and the folder that tells two
pens apart (`Line1` and `Line2` above) too. The tag name is never cut: when even
`…/Temperature` does not fit (a chart about 140 px wide beside a sidebar), the label
takes more lines, its unit after it, broken after a `/` (`Line1/` over `Temperature °C`)
and inside the name only when the name alone is wider than the legend; the row grows
to show every line. A name set on the chart takes more lines the same way. (The x-trace
boxes keep their fixed width and cut as before.) Pens from more than one tag provider
have the provider as their first folder.

The same label is used in the x-trace boxes, the step lanes' headers, the Pens
tab (with the whole path under it), the phone readout, the alarm list, notes and
calculated pens, which name their inputs by their shortest label
(`derivative(Line1/…/TIC101/PV, 3600)`), also under a calculated pen with a name of
its own (`Calculated: derivative(Line1/Flow)`), never by a tag's tooltip. A name set on the chart is used as
typed; a bound pen is named by its binding's `name`. The tag's tooltip is in the
legend item's tooltip and the Tags tab. CSV and Excel columns carry the whole
tag path (or the name set on the chart).

**Layout.** Pens are in the Pens tab's order, step lanes last, and a hidden pen
keeps its place. Columns are as wide as the widest label needs (150 to 260 px), at
least two from 340 px wide, but never so narrow that a label would lose more than
whole folders: then there are fewer (one on a narrow phone). The legend shows up to three rows (two below a
component height of 560 px, one below 340 px); with more pens the last cell says
**+N more**, which opens every pen in place (up to half the component's height,
then it scrolls) and folds back with Show fewer.

**Items.** A swatch drawn as the pen is (a line in its dash, an area, bars, a
dot, or a lane's state colours), `ƒ` for a calculated pen and a chain for a bound
one, the label, the unit, and for bars per period what a bar is (`sum per hour`,
shortened to `sum/h` in a narrow column). Pointing at an item brings that pen
forward on the chart and fades the others (with the mouse, or moving to it with the
arrow keys; a tap does not, and the pointer on the plot or an editor closing ends it). Click to hide or show a pen;
Alt-click to show only that pen, and again to show every pen. A pen with an error
has a ⚠ (the tooltip says what), a pen with no data in the range a hollow
swatch. The arrow keys move through the items, Space or Enter toggles one.

**Loading and load times.** While a pen's data is read, a spinner in its colour takes its
swatch's place (once the read has taken a quarter of a second, so a quick one does not
flicker). A long range that is not live draws the line of a pen read aggregated on the Core historian
in two steps (on Ignition 8.3.3 and later): first a lighter quick line of its averages, minimums and
maximums (slices with nothing stored left out, a gap drawn where the tag's own gap rules say one is),
while the spinner keeps turning, then the line
with its quality (bad and uncertain data), which replaces it once read. The quick line is only drawn:
the x-trace, the Pens tab, the range brush and calculated pens wait for the line with its quality, and
a step lane never shows it. On the TimescaleDB historian a
line likely to be aggregated is read in one step, as before; it draws a quick line first only where its
values are counted first and that count decides it is aggregated. A read that waited long for its turn,
or one made again after a read that did not come through, is made in one step. A calculated pen spins
while one of its inputs does, and "+N more" spins while a pen it folds away does. Each item's tooltip says so while it loads, and its last read's times: the whole wait, from asking
the gateway to the pen's data in the browser, and of it the historian's query on the gateway.
**Load times** (View menu, or Chart settings; kept in the browser, off at first) also puts them
after each pen's unit (`0.42 s · query 0.35 s`), in room kept for them so the legend never
moves; on a phone in the Pens sheet (opened by its **Load times** button in a free cell, else by "+N more" in the last pen's place). The times stay until the pen's next read comes in or ends without its data (a refresh of bars still open keeps them). Bound
and calculated pens and comparisons have none, and a dashboard tile shows none. A phone's
pinned trace or range brush takes the legend's place, spinners too, until it is removed: the
toolbar then shows "Loading" while a read is on its way.

**Head.** The shared folders on the left; comparisons ("1 day earlier", "From 20 Nov
08:00"), the alarm count and a notes error on the right. Comparisons that do not fit
fold into "+N", whose tooltip names them; a click or tap on it lists every comparison
with its dash and start (a sheet at the bottom on a phone). Pointing at a comparison (or moving to it with
Tab) brings its curves and x-trace boxes forward and fades the rest, as pointing at a pen
does; a click or tap, on its key or in that list, keeps it so until it is clicked again.

**Dashboard tiles** (`display: "clean"`): the same grid with static items, two
rows (one in a tile under 340 px high), no prefix (it is in each tooltip), and
"+N more" opens every pen in a popover over the tile, which keeps its size. Step
lanes are not listed: each lane's header on the plot names it and carries its
colour key. A tile of only step lanes has no legend.

**Phone** (a component under 600 px wide): two columns of rows a finger can hit
(one when two would cut a label), with no pencils: the room is the labels'. "+N
more" opens a Pens sheet with every pen, its whole path, a checkbox and a pencil
for its settings. Tap
the chart to pin a trace: its values replace the legend (the time, ‹ › between
pinned traces, × to remove it), each pen's label with its value in its unit and
format. Each value is shown whole, the label giving way to it; under a bar's value a
second line says what the bar is, its period and whether the period reaches beyond the
view (what a desktop's tooltip says). Each earlier period a pen is compared with has a row
under the pen's, in its dash: the time its value is from ("Fri 27 Nov 13:27") and the value,
as the desktop's x-trace box says them. The readout takes the legend's room (its rows
scroll; "2 more readings ↓" and "3 more readings ↑" say how many are below and above
until they are scrolled to, and a new trace opens at its first reading), so the plot
keeps its size. Removing the last trace brings the legend back. Range brushes (the **⋯** menu's
Range brush) take the legend's place the same way, one brush at a time: the newest of a pinned
trace and a brush is the one shown. The toolbar's Plots and View
buttons say their word beside the icon.

## Editors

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
- **Live**: every change applies at once, as the foot of Chart settings and a
  pen's settings says (calculated pens apply with Add or Apply, as a half-typed
  expression is not a pen). The pen being edited is brought forward on the chart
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
  while it is open; Escape closes it, and the focus goes back to what opened it
  (the row or legend pencil of the pen last edited).

## Component props

| Prop | Default | Meaning |
|---|---|---|
| `configuration` | `default` | Name of the gateway configuration. |
| `chartId` | `""` | Saved chart to open. Bind to the page parameter of `/trends/:chartId`. |
| `chartUrl` | `/trends/{chartId}` | Page URL of a saved chart in this project, `{chartId}` where its id goes. The path: of the charts on a page, only the first full, editable one with such a `chartUrl` that keeps its `urlKey` owns it: Open, Save, New and Delete move the path to the chart's page (browser Back and Forward follow), and a saved chart's page opens that chart. Any other chart, also one with `chartUrl` empty, leaves the path alone and opens the chart its own `chartId` names. The fragment is apart from that: a chart that keeps its `urlKey` (`urlState` on) keeps its state there, and one that does not own the path also the saved chart on screen, so a reload and a copied link (to the page's own address) bring that chart back with its state, whatever `chartUrl` says. With `urlState` off and `chartUrl` empty, a saved chart cannot be linked or kept over a reload. |
| `newChartUrl` | `/trends` | Page URL of a new chart (after New and Delete). |
| `urlState` | `true` | Keep the full chart in the URL after `#pcu=`. |
| `timeZone` | `""` | IANA zone such as `Europe/Brussels` for the axis, x-trace and export. Empty: the browser's zone. |
| `initial` | 8 h, live | The chart shown without a saved chart or link: `pens` (`[{path, name?, color?, unit?, format?, width?, dash?, line?, limits?}]`, `limits` as in the chart state, see *Limits*; `name`, `unit` and `format` are text, `color` a colour, `width` 1 to 4 (px), `dash` `solid`, `dashed` or `dotted` and `line` `linear` or `step` (a step line), as in a link, else left out), `span` (a number with `s`, `m`, `h`, `d`, `w`, `M` or `mo` for a month of 30 days, or `y` for 365 days: `15m`, `8h`, `7d`, `1M`), `live`, `stacked`. |
| `boundPens` | `[]` | Pens whose data you bind (see below). |
| `annotations` | `[]` | Bound annotations: `[{time, endTime?, text, color?}]`. The chart shows the newest 1,000 touching its range ("Notes: more not shown" when there are more), each text cut at 1,000 characters; `color` is a colour as a pen's (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()` or a colour's name), else the default. |
| `compareTo` | `[]` | Earlier starts to compare with, such as the starts of the last batches: epoch milliseconds or ISO 8601 text (a date, midnight UTC, or a date and time with `Z` or an offset such as `+01:00`, `+0100` or `+01`; a date and time without one, and other text, is ignored). Each is a comparison of the chart's span from that time, lined up with the chart's start (see *Comparisons*). At most 4 comparisons in all, with the ones picked on the chart. |
| `view` | `{}` | Chain View or Capsule Time of a condition, set by the view: `mode`, `condition` (a name, or a definition to add), `periods` or `last`, `refs` (see *Chain View and Capsule Time*). Applied to the view's own chart and on each change. |
| `panel` | open, 320 px | The side panel: `open`, `width`. |
| `readOnly` | `false` | Hide the chart actions and the tag browser: a fixed trend for an overview screen. A layout choice, not a permission: what a user may read and save is decided by the configuration. |
| `hideTagsWithoutHistory` | `null` | Whether this chart's tag browser and search leave out tags that store no history. `true` or `false` overrides the configuration's *Hide tags without history* for this chart, either way, so a view of realtime tags can list them where the configuration hides them. Like the setting it changes only what is listed, not what the chart may read: the browse roots, excluded paths and allowed historians still decide, and a tag on the chart, in a saved chart or a link stays. Any other value (`null`, the default, also a view from before this prop, text such as `"true"`, or a number such as `0` or `1` from an integer binding) follows the configuration. The gateway reads the prop as it reads `configuration`: set it in the view or by a binding or script, as a write from the browser is ignored. A bidirectional binding lets such a write through (it writes the binding's source, which then sets the prop on the gateway), as for `configuration`. A change starts the tag tree again and searches the query typed again. |
| `display` | `full` | `clean`: only the chart, for a dashboard. No toolbar, side panel or range controls; the range comes from `initial` (or the saved chart in `chartId`); hovering shows the values. Implies `readOnly` and no URL state. |
| `cleanNavigation` | `false` | In clean display, enable drag to pan and Alt/Option-scroll to zoom time. Plain scrolling still moves the page. |
| `brushColumns` | `["min", "max", "avg", "delta", "first", "last"]` | The statistics the range brush table shows in this view (see *Range brush*): any of `min`, `max`, `avg`, `median`, `stddev`, `lcl`, `ucl`, `sum`, `count`, `beyond`, `delta`, `first`, `last`, in any order (the table keeps its own). A user's pick in the table's **Columns** menu goes with their chart, in its link and saved chart, and comes first. Empty, or no name it knows: the default. |
| `liveDelivery` | `batched` | `responsive` sends live samples on changes, grouping bursts to at most ten batches per second. `batched` chooses an interval based on the time range and plot width. |
| `theme` | `light` | `dark` for the dark theme. Every colour is a `--pcu-*` CSS variable that the component's `style` can set, in either theme (see *Themes and colours*). |
| `legend` | `true` | In the clean display: show the legend under the plot. |
| `quickRanges` | the 12 below | The time picker's quick ranges: `[{label, from, to}]`, `from` and `to` as in the time picker. `[]` hides the list (see *Quick ranges*). |
| `range` | `{}` | A range the chart follows: `from` and `to` as in the time picker (`now-8h`, `now/d`, `2026-11-26 08:00`), in `timeZone` when it has one (else the chart's, so a change of the chart's `timeZone` moves it), or `start` and `end` in epoch ms. Each change moves the chart there; `from` and `to` relative to now keep following the clock. Bind it to a Time Range component's `value` (see below). Empty: the chart keeps its own range. |
| `urlKey` | `pcu` | This chart's entry in the URL fragment (`#pcu=...`). On a page with several charts, give each its own: of two charts with the same key only the first keeps it, and the other stays out of the URL (the Designer warns on it). Letters, digits, `_` and `-`, at most 40; other characters are dropped (so `line 1` and `line1` are the same key). |
| `syncGroup` | `""` | Charts on a page with the same group share their time (see *Synchronised charts*). Empty: not synchronised. |
| `output` | | Written by the component: `start`, `end`, `dataStart` (epoch ms), `live`, `chartId`, `title`, `changed`. Bind query parameters of bound pens to `output.dataStart` and `output.end` (see *Following the visible range*). Not written in the Designer, which saves every prop a component holds with the view. |

Events: `onChartSaved` (`{chartId, title}`) and `onChartDeleted` (`{chartId}`).

### Quick ranges

`quickRanges` lists the ranges the time picker offers in one click, in its order.
A new component starts with these twelve, written out in its props so you can
change, reorder or remove them:

```json
[
  { "label": "Last 15 minutes",   "from": "now-15m",  "to": "now" },
  { "label": "Last 1 hour",       "from": "now-1h",   "to": "now" },
  { "label": "Last 8 hours",      "from": "now-8h",   "to": "now" },
  { "label": "Last 24 hours",     "from": "now-24h",  "to": "now" },
  { "label": "Last 7 days",       "from": "now-7d",   "to": "now" },
  { "label": "Last 30 days",      "from": "now-30d",  "to": "now" },
  { "label": "Today so far",      "from": "now/d",    "to": "now" },
  { "label": "Yesterday",         "from": "now-1d/d", "to": "now-1d/d" },
  { "label": "This week so far",  "from": "now/w",    "to": "now" },
  { "label": "Previous week",     "from": "now-1w/w", "to": "now-1w/w" },
  { "label": "This month so far", "from": "now/M",    "to": "now" },
  { "label": "Previous month",    "from": "now-1M/M", "to": "now-1M/M" }
]
```

`from` and `to` take the time picker's expressions: `now` with offsets (`s`, `m`,
`h`, `d`, `w`, `M`, `y`), a rounding to the start of a unit (`now/d` is today
00:00; as `to`, the end of today), offsets after the rounding, or an absolute
time. A `to` of `now` follows the clock. Weeks start on Monday, and rounding
works in the chart's time zone. Ranges of your own, for example shifts:

```json
{ "label": "Early shift today", "from": "now/d+6h", "to": "now/d+14h" },
{ "label": "Production day, yesterday", "from": "now-1d/d+6h", "to": "now/d+6h" }
```

The range button then says "Early shift today" when that range is shown. An
entry without a `label` is named from its range. An entry that does not read
as a range (`now-8x`), or that is longer than the configuration's maximum
range, stays in the list but cannot be picked: it shows a warning sign and the
reason in its tooltip, and the browser console names the entries that do not
read. With more than 12 entries the list gets a search field. The prop is
read when it changes, so it can be bound.

### Comparisons

View > Compare with (or **Chart settings**) has the presets (1 day, 1 week or 1 year earlier) and
Other times…, where you add earlier start times, typed as in the time picker
(`2026-11-20 08:00`, `now-3d`) or picked on a calendar. A chart compares with
at most four periods at once, the preset counting as one. Each comparison
reads the chart's span from its start, and its start lines up with the chart's
start. A time less than a second before the chart's start (or not before it), or
a century or more before it, is refused, as a link would not keep it.

A typed time is kept as its distance from the chart's start, so a live chart
keeps comparing with the same stretch as it moves, and zoom and pan move the
comparison along. Saved charts and links keep the comparisons. A pen whose earlier
data did not come through this time (the gateway busy, the historian not answering
in time) is said once and read again on its own after 10 s, then up to a minute.

A pen shown as bars per period is compared with the bars of the earlier period, read
with the same period and value (a sum per hour a day earlier) and drawn as outlines in
the comparison's dash over the pen's own bars. The x-trace says the earlier bar that
holds the time, its tooltip that bar's own period ("1 day earlier, Sat 28 Nov 19:00 to
20:00"). A pen whose bars, or earlier bars, did not come through this time (the gateway
busy, no answer in time) is read again on its own after 10 s, then up to a minute, also
on a fixed range whose bars have all settled; the other pens' bars stay as they came.

`compareTo` does the same from a binding, for example the starts of earlier
batches from a named query (here 20 Nov 08:00 and 23 Nov 14:30, Brussels time):

```json
"compareTo": ["2026-11-20T08:00:00+01:00", 1795440600000]
```

A date and time names its zone (`Z` or an offset): without one it would be another
instant in each browser's time zone, so `2026-11-20T08:00:00` is ignored. Its times
are lined up with the chart's start when the prop changes and when a
chart opens. They are not saved with a chart (the view supplies them), and the
dialog lists them as "from the view".

## Bars per period

A tag pen shown as bars (the pen's settings, Show as: Bars) has a **Bars** setting:

- **One bar per**: Automatic (a bar per point as the chart reads the pen, the average of its
  slice when the range holds more points than the chart is wide), or a number and a unit:
  minutes, hours, days, weeks or months.
- **Each bar is** the sum, the average, the median, the minimum, the maximum or the count of
  the values stored in its period. A period picked starts with the average. For a pen whose unit
  is a rate (per second, minute, hour, day, ...: `m³/h`, `kg/min`, `units per hour`) the average
  comes first ("the average (for a rate)"), the sum is called "the sum of stored values", and the
  settings say why (see below). A count counts every good and uncertain value, text and booleans
  too; the other values take numbers (a boolean as 1 or 0), so a text tag's bars are counts, and
  any other value for it is refused with why.

Periods follow the chart's time zone, by one fixed rule, so a pan or zoom never changes what a
finished bar holds. Minutes and hours start again at every midnight: every 15 minutes falls on
:00, :15, :30, :45, every 8 hours on 00:00, 08:00 and 16:00, a day the clocks change has 23 or 25
hourly bars, and a period that does not divide the day (5 hours) ends short at midnight. A bar of
minutes or hours is at most a day. Days run from midnight to midnight, weeks from Monday, months
from the first; several of them per bar are counted from 1970 (every 3 months falls on January,
April, July and October, every 2 weeks on the same Mondays in every year).
A bar is drawn across its whole period, under the line pens. The period that has not ended yet
(it holds now) is drawn lighter with a dashed edge; a bar whose period the view cuts, at the left
or the right edge, fades out towards that edge, as it goes on outside the view.

The gateway reads the bars from every stored value, on every historian, bad ones left out: up
to 2,000,000 stored values per pen (counted first by the historian's Count, and again as they are
read, whatever their quality: a read that gets more than that, because the historian's Count left
some out, keeps none of them and the bars come from the aggregates instead; the Core historian
reads about 600,000 a second on the dev stack, so 2,000,000 take about 3 s), and up to 2,000,000
values per read for a median (every row counted as it is read, whatever the historian's Count
said first; a median takes its memory from what the gateway keeps for medians as its rows come,
and one that finds none left is refused as busy). No historian's own count or share of good decides that part of a
range can be taken from its aggregates instead: the Core historian counts and sums bad samples
too, and the TimescaleDB historian decides what is good by a rule of its own (a quality code of
192 or more, so values stored as Good_Unspecified were not counted). Above that budget, and on a
historian that cannot count its values, the bars are the historian's own Sum, Count, Minimum and
Maximum per period, or per slice that fits every period exactly (an hour for days on the days the
clocks change, ten minutes for 50-minute bars whose last bar of the day is 40 minutes), added up,
which may count bad values: the pen's legend tooltip then says "These bars may include
bad-quality values", and so does the x-trace of each bar whose own period was read so (a bar a
later refresh read value by value does not). An average is the Sum over the Count only on the Core historian,
whose Count counts what its Sum adds; on the TimescaleDB historian (its Count leaves out what its
Sum adds) and on any other historian it is the historian's own average of a period read as one
slice, and a period read in several slices has no average bar. On the TimescaleDB historian those of 5 minutes or more come from
rollups of whole 5-minute buckets and whole hours on UTC, each counted in the slice it starts in,
so the slices are only as long as those fit: on a chart in Asia/Kolkata (UTC+5:30) hourly bars are
read in half hours, a day's bars in 45 minutes. On any other historian the slices start on a
whole multiple of their own length since 1970 (UTC), as the Core historian takes an analog tag's
Sum, Minimum and Maximum in such windows whatever the read's start: a day's bars in Brussels are
read in hours (a day there starts at 23:00 or 22:00 UTC), in Kolkata in half hours. A period with values in a slice the historian
gives no usable aggregate for (none, or one marked bad, such as a minimum of 0 at bad quality, a
count marked bad or uncertain, or a count of 0 beside a sum, values its Count left out), or a slice the historian gave no row for at
all (except on the TimescaleDB historian, which leaves a slice with nothing stored out), then has
no bar, rather than the total of the rest of it; the legend tooltip says "Some periods
have no bar". Both warnings stay only while bars they were said of are on screen: once a refresh
reads those periods again whole, or they leave the view, they go. At most
5,000 bars per pen, and 200,000 bars in one answer over all the chart's bar pens (40 pens of 5,000):
a pen past that is refused with why, unread. The periods at both ends are read whole, so a read reaches up to one period
beyond each end of the range; the whole read must fit the configuration's maximum range (a bar of
a month on a seven-day configuration is refused, with why). On a live chart, and on a range that ends later than now, the bars are read again every
30 seconds.

Only good and uncertain values count. The sum adds the values *as stored*: right for amounts
logged per event (a count, a batch weight); for a rate such as m³/h, which a historian stores
more often when it changes faster, pick the average: the sum of a rate grows with how often it was
stored (an hour with 1,949 stored values against one with 60), not with the amount, so it is no
total. (A total over time, the rate times the time it held, is not offered: it needs the time each
value held, gaps and bad quality included, which the historian's aggregates do not give.) A sum of a rate (a unit per second, minute,
hour, day, ...) is shown without a unit, as "sum of stored values": it is neither m³/h nor m³. A
count has no unit either.

A plot with bars always shows zero, as a bar's height is its value. The period that has not ended
yet is left out of the automatic range while finished bars are in view, so it never squashes
them. A bar beyond the plot (that period once it outgrows the finished ones, or any bar on an axis
scaled by hand) is cut at the plot's edge with a cap there that says its value without hovering
("▲ 102,138.9 so far"), below a note flag, or the title of a note period, it would cover; the x-trace's box of that bar goes
below the cap's label, never over it. The pen's line in the Pens tab says it too ("the last one so far:
102,138.9, above the plot"). The x-trace gives the value and the pen, and under them what a bar
is and its period, in one format for every bar ("sum of Fri 27 Nov 08:00 to 09:00", "sum of Fri 27
Nov 23:00 to now", a whole day as "Fri 27 Nov"). Its tooltip says when the period reaches beyond the
view, so the value includes values outside it; a phone's readout says it on a line under the value.

In the chart state (saved charts and the URL) a pen has `"style": "bar"` and
`"bars": {"every": 1, "unit": "hour", "value": "sum"}` (`unit`: minute, hour, day, week, month;
`value`: sum, avg, median, min, max, count).

## Limits

A pen's settings have a **Limits** section (not for step lanes): **Show limits**, how they are
**drawn** (Lines, Band, Both), a row per level (HiHi, Hi, Lo, LoLo) and **Mark the line beyond
its limits** (on by default).

- **From the tag.** A tag pen shows no limits until they are switched on, then the levels its
  alarms give. Left empty, a level's field shows the tag's value in grey with where it comes from
  (`alarm High level`); type a value to use your own instead, or untick a level to leave it out.
  A level the tag does not give reads *Not set*, greyed.
- **Out of order.** A value typed out of order (HiHi below Hi, Lo above Hi, ...) is not taken on:
  the chart and its link keep the last limits, the field changed last turns red and says what it
  must be against its neighbour (Hi typed at 30 under Lo 42: `must be above Lo 42.0`; Lo and LoLo
  say nothing), and **Restore the last limits** goes back to them. Closing the
  settings (or moving to another pen) with values out of order drops them and says so, in the
  field's words (`Limits of Tank/Level not changed: Hi 1,000,000,000.0 must be below HiHi 99.0, so
  the chart keeps its last limits.`). Limit values are in the pen's number format, a long whole
  part grouped in thousands. Levels out of
  order on the tag or in a binding are drawn as they are, with a note in the Limits section.
- **What a field says** follows what is in the fields now: a field that does not read as a number
  says why (`not a number`, `too large: at most 1e15`, `too close to zero`), the chart keeps its
  value for that level meanwhile, and the other fields are checked without it.
- **How alarms map to the levels.** Only enabled alarms with a setpoint count (an alarm whose enabled
  setting cannot be read as true does not). Every alarm of the tag is read, up to 500; a tag with more
  says so in the Limits section. An *Above Setpoint*
  alarm is a high limit, a *Below Setpoint* alarm a low one, and an *Outside Setpoints* alarm gives
  a low and a high (its two setpoints). Of the high limits, the lowest is **Hi** and the highest
  **HiHi**; of the low ones, the highest is **Lo** and the lowest **LoLo**. A tag with only one high
  limit has a Hi, unless its alarm is named as a HiHi (`HiHi`, `High High`, `HH`, ...); likewise
  LoLo (`LoLo`, `Low Low`, `LL`). Other modes (Between Setpoints, Equal, Bit, Out of Range,
  conditions) set no level. The value is the setpoint in force, also when it is bound to another
  tag or an expression.
- **Engineering range.** *HiHi and LoLo from the engineering range* uses the tag's `EngHigh` and
  `EngLow` for those two levels instead (every tag has a range, 0 to 100 by default, so this is a
  choice, never automatic).
- **Following the tag.** A tag's alarms are read only for pens that show limits from it (and while
  the pen's settings are open, which say what the tag offers): browsing, history and pens without
  limits never read them. While a visible pen has a level from its tag (not every level typed or
  off, and not drawn as a step lane), the chart reads the tag's alarms and range again every 15
  seconds, so a changed setpoint (in the Designer, a script, or an operator's setpoint tag it is
  bound to) shows within 15 seconds. The limits are the tag's current ones, drawn across the whole
  range: the tag keeps no history of its setpoints. So on a range that reaches back more than an
  hour before now (live or not: a live week, Yesterday, a day that ended two minutes ago), the
  levels read from the tag are called **current**; a chart of the last hour or less shows them as
  they are: their labels
  read `Current Hi 82.0 %`, the x-trace `▲ current Hi` (`above current Hi 82.0 %`), and the Limits
  section says they may not be what applied then. Typed levels and a binding's are as given, and
  never called current: type a level to give the one that applied.
- **Bound pens** show the limits their binding passes (see [Bound pens](#bound-pens)) until the
  chart switches them off; **calculated pens** take typed values, or a pen's (see *From a pen*).
- **Bars of a count or a sum per period** (see [Bars per period](#bars-per-period)) are in other units than the pen, so
  its limits are not drawn on them or named in the x-trace; the Limits section says so, and keeps
  them for another value per period.
- **From a pen.** Under the levels, **From a pen** lists the chart's other numeric pens of the same unit (or
  without one), none shown as bars per period or a step lane: drag one onto a level (from there or from the Pens
  tab), or click it and pick the level it gives; a pen it may not follow, dropped, is refused with why. That
  level then follows the pen's values over time, each held to the next, so it steps when they
  change: a bound pen fed by a product or equipment table, or a setpoint tag with history, which
  gives the limit that applied then (never called current). The pen is hidden as it starts to give
  a level, so the chart does not show it twice (show it again in the Pens tab). A bad value or a gap
  in it leaves the level out there, as does the time before its first value. The level's label
  names the pen and its value at the plot's left edge (`Hi (Setpoint) 82.0 %`); the line's colour
  beyond it, the x-trace's `▲ Hi`, bars and the range brush's **Beyond** all take the level at that
  moment. The × beside it, or unticking it, stops it following the pen.
- **Valid values.** A limit is zero or a number from 1e-12 to 1e15 in size, from any source (typed,
  saved, a link, a binding, a tag); anything else is no limit.

**Drawing.** Hi and Lo are a thin dashed line in amber, HiHi and LoLo a heavier dash-dotted line in
burnt orange (so an orange pen's solid line is never taken for one),
each with its level, value and unit (`Hi 82.0 %`) on a light chip at the plot's left end (away from
the newest values), a high limit's label above its line and a low one's below; on a plot with
several pens (on one axis or two), a square in the pen's colour starts the label, followed by the
pen's name where the plot is wide enough (not on a phone). The labels of all pens and axes in a plot are placed together so none
covers another (two pens with the same Hi get a label each, one under the other), clear of note
flags at the top of the plot. A pen's lines, bands and labels fade with it while another pen is
pointed at in the legend. The band shades the plot beyond
each limit, lightly, out to the next limit and the edge. Red stays for bad quality and critical
alarms. Beyond a limit (strictly beyond: a value on a limit is inside it, on the high and the low
side alike; of two levels at one value, the outer one) the pen's line (or bar) takes that limit's
colour; a line is also shaded lightly from the limit out to the line, with a halo along the line
there and the line stitched with short white gaps, so the excursion shows by its shape, width and
pattern as well as its colour, also on a low plot on a phone (the default palette has
an amber and an orange pen, close to the limits' colours, which stay the status palette's warning
and serious); and an x-trace box adds
`▲ Hi` or `▼ LoLo` after the value (the tooltip says `above Hi 82.0 %`); the legend never changes.
Automatic axes take in the limits near the data (within one data span of it), so a limit far away,
such as an engineering high of 1,000 over values of 50, does not flatten the line: it is not drawn,
and its label waits at the plot's edge (`HiHi 1,000 ↑`).

**In the chart state** (saved charts and links) a pen's limits are `"limits": {...}`: the levels
`hihi`, `hi`, `lo`, `lolo` as typed numbers (`null`: that level left out; absent: the tag's or
binding's), `draw` (`line`, `band`, `both`), `eng: true` (the engineering range as HiHi and
LoLo), `plain: true` (the line keeps its colour beyond them), and `off: true` for a bound pen whose
binding's limits are switched off, and `pens` the levels that follow a pen of the chart, by its id
(`"pens": {"hi": "p2"}`). `{}` is the tag's limits as they are. Charts and links from before limits
open as they did.

The sample project gives the demo tank level four alarms (Hi 82, HiHi 88, Lo 42, LoLo 36) and a
range of 0 to 100 %, the line 1 temperature an *Outside Setpoints* alarm (58 to 66), and the lab
pH bound pen limits in its binding.

## Time Range component

**PowerChart Ultra Time Range** (same palette category) is the chart's time picker on its own,
for the top of a dashboard: the same panel (quick ranges, From and To, the calendar, relative
expressions), back and forward, zoom out and Live. Bind each chart's `range` prop to its `value`, and one
picker moves every chart; bind queries to its `start` and `end`.

| Prop | Default | Meaning |
|---|---|---|
| `from`, `to` | `now-8h`, `now` | The range, as in the time picker. Written back when the user picks one, or when a chart bound to it zooms or pans (see *Synchronised charts*); set them to move it. |
| `timeZone` | `""` | IANA zone for the range. Empty: the browser's. |
| `maxRangeDays` | `366` | Longest range that can be picked. |
| `quickRanges` | the 12 above | The quick ranges, as on the chart (see *Quick ranges*). |
| `refreshSeconds` | `10` | While live: how often `start` and `end` are written again. |
| `theme` | `light` | `dark` for the dark theme, as the chart's (see *Themes and colours*). |
| `start`, `end`, `live`, `label` | | Written by the component: the range in epoch ms, whether it follows the clock, and the range in words. |
| `value` | | Written by the component: all of the above together with its `timeZone` and `source` (its id, new each time it shows), for a chart's `range`. A chart bound to it works From and To out in that zone, so it reads the same hours as the picker and the queries bound to `start` and `end`, also when the chart shows another zone. |

In the Designer the Time Range writes none of these (the Designer saves every prop a
component holds with the view): a chart bound to it follows it in a session.

The sample project's `/dashboard` page shows it: one time range above four clean charts.

## Themes and colours

The chart and the Time Range component come in a light theme, the default, and a dark one:
set `theme` to `dark`. Every colour they use is a CSS variable (a custom property) named
`--pcu-...`, with a value for each theme: the toolbar, the side panel, menus, editors and the
time picker, and the chart itself (grid, axes, limits, alarms, notes, step lanes), which reads
the same variables. Set one on the component and it wins over the theme's value, in either
theme, on the chart too.

**Following the session's theme.** Perspective's theme is a session prop, so bind `theme` to an
expression, for example for Perspective's `dark`, `dark-cool` and `dark-warm`:

```
if(indexOf({session.props.theme}, "dark") >= 0, "dark", "light")
```

**Changing a colour.** In the component's `style` (the Designer's property editor, or the view's
JSON), add the variable as a key:

```json
"style": { "--pcu-surface": "#101418", "--pcu-grid": "#26303a", "--pcu-accent": "#00a050" }
```

For every chart in a project, put a rule in the project's Advanced Stylesheet or a Perspective
theme file. It must be on `.pcu` (both themes), `.pcu--dark` (the dark theme only) or
`.pcu:not(.pcu--dark)` (the light theme only). A value on `:root`, where Perspective's theme
files declare their own variables, does not reach the chart: the component sets its defaults on
`.pcu`, and those win over anything it would inherit.

```css
.pcu { --pcu-accent: #00a050; }
.pcu:not(.pcu--dark) { --pcu-limit-hi: #b8860b; }
.pcu--dark { --pcu-surface: #0d1117; --pcu-raised: #161b22; }
```

The defaults count for nothing in CSS (they sit in `:where()`), so any of these rules wins over
them, whatever the order of the stylesheets. Between rules of your own the usual CSS order
applies. A change applies at once, the chart's colours included, also when a stylesheet loads
later (a theme switched in the session).

**The main colours.** Most changes need only these. The hover, soft, line, ink and faint shades
of the accent, critical and warning colours follow them (below). On a light accent, such as a
yellow, set `--pcu-on-fill` to a dark colour as well, for the text on it.

| Variable | Colours | Light | Dark |
|---|---|---|---|
| `--pcu-surface` | The component's and the plot's background | `#fcfcfb` | `#1a1a19` |
| `--pcu-raised` | Buttons, fields, menus, side panel, editors, dialogs, the time picker; the ground of labels and x-trace boxes on the chart | `#ffffff` | `#232322` |
| `--pcu-line` | Borders | `#e0dfd9` | `#3b3a37` |
| `--pcu-grid` | The chart's grid lines | `#e6e5e0` | `#2e2e2b` |
| `--pcu-ink` | Text | `#0b0b0b` | `#ececea` |
| `--pcu-ink-2` | Secondary text, axis labels and units, a note's line without a colour | `#52514e` | `#a6a59f` |
| `--pcu-accent` | Primary buttons, focus rings, the selected tab, ticked tags, the box zoom | `#2a78d6` | `#2a78d6` |
| `--pcu-on-fill` | Text on the accent, on Delete and on a state's colour in a step lane | `#ffffff` | `#ffffff` |
| `--pcu-critical` | Bad quality, critical alarms, Delete, invalid fields | `#d03b3b` | `#c93c36` |
| `--pcu-warning` | Medium priority alarms, the band beyond Hi and Lo | `#fab219` | `#fbb315` |

**Fine-tuning: the derived shades.** Each is mixed from its colour by default, so it follows a
value you set for that colour (on the same element: the component's style or the same rule). Set
one only to tune it. "accent 89% + black" means `color-mix(in srgb, var(--pcu-accent) 89%,
black)`; "+ raised" and "+ ink" mix with `--pcu-raised` and `--pcu-ink`.

| Variable | Colours | Light | Dark |
|---|---|---|---|
| `--pcu-accent-hover` | A primary button under the pointer | accent 89% + black | accent 89% + black |
| `--pcu-accent-soft` | A pressed button's ground, chips, the range in the calendar | accent 12% + raised | accent 25% + raised |
| `--pcu-accent-line` | A pressed button's border | accent 55% + raised | accent 65% + raised |
| `--pcu-accent-ink` | A pressed button's text, links | accent 68% + black | accent 35% + ink |
| `--pcu-accent-faint` | Selected rows, the pen being edited, info notices | accent 8% + raised | accent 14% + raised |
| `--pcu-critical-hover` | Delete under the pointer | critical 87% + black | critical 87% + black |
| `--pcu-critical-soft` | Error notices, invalid fields | critical 10% + raised | critical 16% + raised |
| `--pcu-critical-line` | Their borders | critical 30% + raised | critical 50% + raised |
| `--pcu-critical-ink` | Error text | critical 72% + black | critical 55% + ink |
| `--pcu-warning-soft` | Warnings and badges | warning 16% + raised | warning 12% + raised |
| `--pcu-warning-line` | Their borders | warning 70% + raised | warning 40% + raised |
| `--pcu-warning-ink` | Their text | warning 42% + black | warning 65% + ink |

**Fine-tuning: the other colours.**

| Variable | Colours | Light | Dark |
|---|---|---|---|
| `--pcu-surface-2` | Hover, quiet fills, lines inside panels | `#f4f3ef` | `#2a2a27` |
| `--pcu-ink-3` | Muted and disabled text, axis lines and ticks | `#8a8984` | `#76756f` |
| `--pcu-inverse` | Chips over the chart: the x-trace's time, toasts, hints | `var(--pcu-ink)` | `var(--pcu-ink)` |
| `--pcu-inverse-ink` | Text on those chips | `#ffffff` | `#1a1a19` |
| `--pcu-inverse-accent` | A toast's action | `#9cc3f5` | `#1d5fb3` |
| `--pcu-scrim` | Behind a dialog or sheet | `rgba(0, 0, 0, 0.28)` | `rgba(0, 0, 0, 0.55)` |
| `--pcu-serious` | High priority alarms | `#ec835a` | `#f18a59` |
| `--pcu-good` | The Live dot | `#1baf7a` | `#2cc48c` |
| `--pcu-limit-hi` | Hi and Lo limits | `#a66f00` | `#e0a526` |
| `--pcu-limit-hihi` | HiHi and LoLo limits | `#c25a2b` | `#f07f4f` |
| `--pcu-state-off` | Off, false and 0 in a step lane without a colour of its own | `#c8c7c1` | `#4a4945` |
| `--pcu-future` | The part of a range not read yet | `#5b7fa6` | `#7b9cc4` |
| `--pcu-star` | A favourite's star | `#f2b822` | `#f2b822` |
| `--pcu-star-ink` | Its text | `#a86f00` | `#f2c14e` |
| `--pcu-tree-provider` | A tag provider's icon in the tag tree | `#6250d6` | `#9887ef` |
| `--pcu-tree-folder` | A folder's icon | `#d9a400` | `#d9a400` |

Pen colours stay as chosen in both themes. The palette new pens take is the same too: each of
its colours reads on both surfaces (at least 3:1 on the dark one). State colours set on the
gateway page or in a binding stay as set; the chart's own grey for off and false, and a note's
grey when none was picked, follow the theme.

**Browsers.** The derived shades and a few tints use CSS `color-mix()`: Chrome and Edge 111,
Safari 16.2, Firefox 113 or later, and a Perspective app whose web view is as recent. In an
older one the light theme looks as before 1.2.1, the derived shades take fixed values (so they
do not follow a changed colour), and a few tints in the dark theme (the edges of the calendar's
range, a disabled Save) keep their light colour.

The sample project's `/dark` page shows the trend page in the dark theme, with its `theme` bound
to the session's as above (the page switches the session to Perspective's dark theme while it is
open).

## Synchronised charts

Give charts on one page the same `syncGroup` (any text, such as `plant`) and they share
their time:

- **Hover**: pointing at one chart shows the trace line and each pen's value at that time on
  every chart of the group that shows that time.
- **Pinned x-traces**: a click pins a trace on every chart; removing it removes it everywhere.
- **Range brushes**: a brush drawn on one chart shows on every chart, each with its own table
  of its own pens; removing one, or Clear all, does so everywhere. A clean dashboard tile shows
  no brushes and leaves the group's alone.
- **The range**: a box zoom, wheel zoom, pan, a range picked in the time picker, the arrows
  and zoom out, Back, Reset, Go to now and Live in one chart move them all. The zoom history
  is shared, so Back on any chart undoes the last move of the group.

Each chart keeps its own pens, axes, plots and options; only time is shared. A chart that
cannot show as long a range as the group (its configuration's maximum range) shows the
latest part of it, also after Back or Reset and as a live range moves on, while the group
keeps the whole range (in what it shares and in the zoom history). Its range says so:
"Last 7 days, limited by configuration". The charts may be anywhere on the page, in embedded views too. It all
happens in the browser, so hovering costs the gateway
nothing; charts on another page or in another tab are not synchronised.

A chart that joins a group later (an embedded view that loads, a chart whose group is set)
takes on the group's time, traces and brushes. The first chart of a group brings its own.

**With a Time Range component.** A chart whose `range` follows a Time Range moves its whole
group whenever that range changes, also when it joins (it takes the traces pinned there). A zoom or pan in the group moves that
chart too, and the chart writes that range back to the Time Range: it then shows the group's
range (a zoom as "27 Nov, 17:00 to 18:46", Live off; Back brings "Last 8 hours" back), and its
`from`, `to`, `start`, `end` and `value` follow, so whatever else is bound to it shows the same
time. The next range picked in the Time Range moves them all again. (A chart finds its Time
Range by the `source` in its value, the Time Range's own id: it writes back to that one only. A
range without it, such as a chart's own `{"from": "now-8h", "to": "now"}` or a binding that copies
only From and To, or a `start` and `end`, is written back to none.) Bind one chart of
the group (or all, to the same Time Range) and leave the others unbound.

Each chart keeps its own entry in the URL, so give each its own `urlKey`. Dashboard tiles
(`display: "clean"`) can be in a group too: they follow the group's time and show its
hover. The sample project's `/sync` page shows it: two charts and an embedded tile in the
group `plant` under a Time Range (the tile's configuration allows 7 days), beside a tile in
another group and one in none.

## Bound pens

Bound pens trend data that is not in a historian: SQL tables, LIMS and lab
results, calculations in scripts. Bind `props.boundPens` to a list of pens:

```json
[
  {
    "id": "lab-ph",
    "name": "Lab pH",
    "unit": "pH",
    "format": "0.00",
    "color": "#6250d6",
    "visible": true,
    "gapAfter": "8h",
    "data": [
      { "t": 1764064800000, "v": 7.21 },
      { "t": "2025-11-25T14:00:00+01:00", "v": 7.18, "q": 192 },
      { "t": 1764079200000, "v": 7.25, "min": 7.20, "max": 7.31 }
    ]
  },
  {
    "id": "line1-mode",
    "name": "Line 1 mode",
    "discrete": true,
    "states": { "0": "Stopped", "1": "Running", "2": { "label": "Cleaning", "color": "#2f6fb0" } },
    "data": [[1764064800000, 1], [1764068400000, 2]]
  },
  {
    "id": "batch-yield",
    "name": "Batch yield",
    "unit": "%",
    "style": "bar",
    "data": [[1764064800000, 96.4], [1764151200000, 97.1]]
  }
]
```

**Pen fields**

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Stable id. Saved charts and links refer to the pen by it. |
| `name` | no | Shown in the legend, x-trace and export. Default: the id. |
| `unit` | no | Engineering unit; pens with the same unit share an axis. |
| `format` | no | Number format such as `#,##0.0`, `0.00`, `0.0%`. |
| `color` | no | A colour: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()` or a colour's name. Default (also for anything else): the next palette colour. |
| `visible` | no | Default `true`: on the chart when it opens. `false`: it waits in the side panel under *Bound pens*. |
| `discrete` | no | Draw as a step lane (booleans, states, text). Text values make a pen discrete on their own. With `discrete: true`, text values stay text as written, so `"001"` and `"1"` are different states. |
| `states` | no | Text per value of a discrete pen, such as `{"0": "Stopped", "1": "Running"}`. A value is looked up as written first, then as the number it writes (`"1.0"` is state `1`), so `"001"` and `"01"` can be named apart. A state can also be an object with a label and a colour: `{"2": {"label": "Cleaning", "color": "#2f6fb0"}}` (`#rgb` or `#rrggbb`). |
| `style` | no | How a numeric pen is drawn when the chart has not set it: `line` (default), `area`, `bar` or `points`. A chart's Show as overrides it, Line and Step line too. |
| `start`, `end` | no | For a pen that follows the visible range: the range its query asked for (`output.dataStart` and `output.end` as it read them), not the times of its first and last row. Epoch milliseconds, ISO 8601 text or dates, whatever `timeUnit` says. Both or neither; `null` counts as given (see *Following the visible range*). |
| `timeUnit` | no | The unit of numeric row times: `ms` (default) for epoch milliseconds, `s` for epoch seconds. |
| `gapAfter` | no | How often the pen has a row at least: milliseconds, or text such as `"90s"`, `"15m"`, `"8h"`, `"1d"`. Rows further apart than that have a gap between them: the line breaks `gapAfter` after the first, and the x-trace says nothing is stored there. An export writes the rows as bound, without those gaps. Without it, rows far apart are a value holding (or a line between samples). |
| `limits` | no | Its limits, shown until the chart switches them off: `{"lolo": 6.8, "lo": 6.9, "hi": 7.3, "hihi": 7.4, "draw": "both"}`. The levels in any case and also as `high`, `low`, `HH`, `LL`; `draw` is `line` (default), `band` or `both`. See [Limits](#limits). |
| `data` | yes | The rows, as below. |

**Rows.** `data` can be:

- a list of objects. The time key is `t`, `ts`, `time`, `timestamp`,
  `t_stamp` or `date`; the value key is `v`, `value`, `val` or `y` (any case);
  `q` or `quality` is optional; `min` and `max` are optional and draw a band;
- a list of `[time, value]` or `[time, value, quality]` pairs;
- a dataset (a query binding's default return format). Perspective hands it to
  the component as a list of objects, one per row keyed by its column names, so
  the names above apply. Columns of other names (`sampled_at`, `ntu`) are taken
  in their order: the first is the time and the next the value. A script's
  dictionaries keep no order, so give their keys the names above.

Times are epoch milliseconds (epoch seconds with `"timeUnit": "s"`), ISO 8601 text
or dates. The unit of a number is never guessed. ISO 8601 text is a date
(`2025-11-25`, midnight UTC) or a date and time (`2025-11-25T14:00`,
`2025-11-25T14:00:00.250+01:00`, a space for the `T` as SQL writes it, an offset
in hours alone as PostgreSQL writes a `timestamptz` as text, `2025-11-25 14:00:00+01`;
without `Z` or an offset, the browser's time zone); other text (`-5`, `Batch 12`,
`Nov 25 2025`) is no time. Rows are
sorted by time; rows without a readable time (also a dataset row that is not a
list) are skipped and counted in the side panel. Quality is an Ignition quality code, read as Ignition reads it: a
full code (`192` Good, `1073742080` Uncertain, `-2147483136` Bad, as
`qualityCode.getCode()` gives them) or a subcode (0 to 255 good, 256 to 511
uncertain, 512 and up bad), also as text (`"192"`), a name (`Good...`,
`Uncertain...`, anything else bad), or `true`/`false` (also as text). Bad rows are gaps with a red band. Ignition 7 data
integrity numbers (where only 192 was good) read differently: map them to
`true`/`false` or a name in the query.

**Following the visible range.** The component writes the visible range to
`props.output.start` and `props.output.end`, and `props.output.dataStart`: the
earliest time it needs, which reaches back to the start of the earliest
comparison while one is on (in Capsule Time, of the earliest reference period). Bind your query to `dataStart` and `end` so a bound pen reads
what is on screen and what the comparison shows. A reference period that ends after the range has no rows of a
bound pen past `end`. A live chart updates `output`
when it has moved a twentieth of its span, not every second.

Give a pen that follows the range `start` and `end` fields (epoch
milliseconds or dates): the range its rows cover. The chart then knows when a
binding has not caught up: an export writes `output` with the exact range it
exports and waits a few seconds until they are exactly that range, `dataStart` to
`end`, to the millisecond (so pass `output.dataStart` and `output.end` on as
read: the rows of an earlier, wider read, before a zoom in, are not taken), and
otherwise says so instead of writing old rows; the chart on screen allows a
second either side; and a comparison only uses rows of the earlier period. A pen
that has neither field is taken as complete. Give both or neither: a pen with
only one of them, either or both `null` (a binding that clears them while its
query runs still holds the rows of the one before), an end before its start, or
a value that is no time shows none of its rows and says why, and an export
waits for it and then is refused with why.

Include the last row before `dataStart` as well (and, for a line, the first
after `end`): the chart starts a step or a line at the left edge from it.
Without it a sparse pen (lab samples hours apart) shows nothing at the left
edge until its first row in view, and a period comparison, which reads further
back, would show a value there that the chart without it does not.

### Example: script transform

A property binding on `this.props.output` with a script transform (from the
sample project):

```python
def transform(self, value, quality, timestamp):
    start = value.get("dataStart") or system.date.toMillis(system.date.addDays(system.date.now(), -30))
    end = value.get("end") or system.date.toMillis(system.date.now())
    a, b = system.date.fromMillis(start), system.date.fromMillis(end)
    # The rows in the range, with the last one before it and the first one after it.
    rows = list(system.db.runPrepQuery(
        "(SELECT sampled_at, value, approved FROM lab_samples "
        " WHERE parameter = 'pH' AND sampled_at < ? ORDER BY sampled_at DESC LIMIT 1) "
        "UNION ALL (SELECT sampled_at, value, approved FROM lab_samples "
        " WHERE parameter = 'pH' AND sampled_at BETWEEN ? AND ?) "
        "UNION ALL (SELECT sampled_at, value, approved FROM lab_samples "
        " WHERE parameter = 'pH' AND sampled_at > ? ORDER BY sampled_at LIMIT 1) "
        "ORDER BY sampled_at", [a, a, b, b], "powerchart"))
    return [{
        "id": "lab-ph", "name": "Lab pH", "unit": "pH", "format": "0.00",
        "start": start, "end": end,
        # The pH spec (Lo and Hi) and action limits (LoLo and HiHi).
        "limits": {"lolo": 6.8, "lo": 6.9, "hi": 7.3, "hihi": 7.4, "draw": "both"},
        "data": [{"t": system.date.toMillis(r["sampled_at"]), "v": r["value"],
                  "q": 192 if r["approved"] else "Uncertain"} for r in rows],
    }]
```

### Example: named query

Set the pen's fields in the view and bind only its data. With a named query
`Lab/Samples` (parameters `start` and `end`, DateTime):

```sql
(SELECT sampled_at AS t, value AS v FROM lab_samples
 WHERE parameter = 'pH' AND sampled_at < :start ORDER BY sampled_at DESC LIMIT 1)
UNION ALL
(SELECT sampled_at AS t, value AS v FROM lab_samples
 WHERE parameter = 'pH' AND sampled_at BETWEEN :start AND :end)
UNION ALL
(SELECT sampled_at AS t, value AS v FROM lab_samples
 WHERE parameter = 'pH' AND sampled_at > :end ORDER BY sampled_at LIMIT 1)
ORDER BY t
```

(PostgreSQL and MySQL syntax; on SQL Server use `TOP 1`.)

1. Set `props.boundPens` to `[{"id": "lab-ph", "name": "Lab pH", "unit": "pH"}]`.
2. Add a query binding on `props.boundPens[0].data`: the named query, return
   format *JSON* (or *Dataset*), parameters `toDate({this.props.output.dataStart})`
   and `toDate({this.props.output.end})`.

A query binding on `data` alone cannot say which range its rows cover, so leave
`start` and `end` out there; use the script transform above (which returns
both with the rows) when exports and comparisons must know.

## Calculated pens and conditions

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

### Expressions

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

### Conditions

A condition is drawn as a thin lane above the plots, a block for each period it is true, with a
light shade of its colour over every plot behind it. Its row in the Pens tab says how many
periods the range holds (the last one still open on a live chart, growing as values come), and
its legend entry and x-trace say whether it is true. Exported, a condition is a column of 1
(true) and 0 (false) at the real times it changes.

### Chain View and Capsule Time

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

## URL state

The chart (pens, range or live span, view options, x-traces, range brushes, notes) is encoded
after `#pcu=` as `<version>.<base64url JSON>`. Several charts on one page each need
their own `urlKey`: when two have the same, only the first keeps that entry and the other
stays out of the URL (its state is not kept in links or over a reload, and opening or saving
a chart in it leaves the address as it is; its links open a saved chart as saved). The Designer shows
a warning on that chart; the sample's `/twocharts` page shows what happens. The version keeps old links
opening after an upgrade; a link from a newer version says so instead of
guessing. A live chart stores its span, so the link opens on the present.

Signing in loads the page again on its path without the fragment (Perspective does so, 8.3.6).
So that an unsaved chart built before signing in is not lost, a chart of an anonymous session keeps
its entry in the browser tab (`sessionStorage`) as the page is left, and the next signed-in start of
the same page in that tab within 10 minutes opens it again, as if from a link. A signed-in session
keeps nothing, so signing out never brings a signed-in user's chart back. On a shared tab, such as
a kiosk, whoever signs in next in that tab within 10 minutes gets the unsaved chart the anonymous
session left there, read under their own permissions. A kept entry the module cannot read (from a
later version) is dropped without a message. A Designer save
keeps the chart on screen in a browser session already: the views are loaded again in the same page,
and the chart opens from its entry in the address.

## Development

Requirements: Docker, JDK 17 (plus JDK 25 to build for the Ignition 2027 beta), Node is
downloaded by the build.

```bash
./gradlew build          # module (.modl), Java unit tests, Jest tests
cd web && npm test       # Jest only
ops/setup.sh             # fresh dev stack, fully unattended (gateway :9188, PostgreSQL :5437)
ops/deploy.sh            # rebuild and reload into the running gateway
ops/e2e.sh               # redeploy and run the Playwright suite
ops/e2e.sh --fresh       # what CI runs: fresh stack, then the suite
```

**Ignition 2027 beta.** Source `ops/ignition-2027.env` first and the scripts work as usual
in that shell, on a 2027 gateway beside the 8.3 one: its own containers, volumes, ports
(gateway :9227, PostgreSQL :5427) and modules folder (`ops/modules-2027/`), and a module built
against the 2027 SDK on Java 25 (JDK 25 must be installed: a macOS install, or one under
`~/.local/jdks`, which `ops/lib.sh` points Gradle at).

```bash
source ops/ignition-2027.env && ops/e2e.sh --fresh
```

The TimescaleDB historian's 8.3 build is refused by 2027, so by default the 2027 stack runs on
the Core historian and the suite skips the historian's tests (`PCU_TIMESCALE=off`). Its 2027 build
is staged instead when `TSDB_MODL` names that unsigned `.modl`; `PCU_TIMESCALE=required` then makes
the suite run the historian's tests. Setup refuses a file that is not the historian, is signed, or
is built for another Ignition line than the gateway's:

```bash
source ops/ignition-2027.env
TSDB_MODL=/path/to/TimescaleDB-Historian-2027.unsigned.modl PCU_TIMESCALE=required ops/e2e.sh --fresh
```

Both stacks bind-mount the same
`sample/project`, and `build/` and `e2e/test-results` are shared: run one build and one suite at
a time, and review the diff of anything a 2027 Designer saves into the sample project. To move to
a new beta, change the image and SDK in `ops/ignition-2027.env` and run `ops/e2e.sh --fresh`.
The **Ignition 2027 beta** workflow runs **E2E Ignition 2027 beta (advisory)** nightly
on `main` and on demand from GitHub Actions.

`ops/setup.sh` signs the module with a local dev certificate, accepts it and
the EULA without the wizard, seeds the dev config (file secret provider,
PostgreSQL connection, Core historian, alarm journal, configurations `default`,
`restricted` and `timescale`) and starts the sample project, which creates demo
users, tags and 30 days of history, and a few notes through
`system.historian.storeAnnotations`. The demo's analog tags store a value a
minute, the rate of the history it backfills, so a bar's sum of stored values is
the same kind of number for the hour still running as for the hours before it.

The stack also runs the Mustry TimescaleDB historian (provider `Timescale`, in
the PostgreSQL container, which has the TimescaleDB extension) when its checkout
sits next to this one (`../timescaledb-historian-module`, or set
`TSDB_MODULE_DIR`). Setup stages its unsigned build (built once if missing;
`TSDB_REBUILD=1` builds it again) and the sample project fills
`[default]PowerChartTimescale` with history and notes on it, for the `/timescale`
page and the `timescale` configuration. Without the checkout the stack runs on
the Core historian only. Demo users: `alice` (Operator), `bob` (Engineer), `carol` (Engineer,
Lead), password `Trend-Demo-2026`; gateway admin `admin` / `password`.

The sample project hides Perspective's app bar toggle (session property
`appBar.togglePosition` set to `hidden`): it floats over the bottom right of the
page and covered buttons on a phone. In a project of your own that keeps it, the
component lifts its editors' buttons and the last rows of its lists clear of it
(and of the device's safe area).

The sample project's pages on the local dev stack that `ops/setup.sh` starts (port 9188 on
your own machine, not a public site):
<http://localhost:9188/data/perspective/client/powerchart/trends> (Core historian, with the
bound pens Lab pH, Lab turbidity and Batch yield), `/timescale` (TimescaleDB historian), `/dashboard` (clean charts),
`/overview`, `/restricted`, `/batches`, `/sync` (synchronised charts), `/dark` (the dark theme),
`/twocharts` (two charts with one `urlKey`); for the end-to-end tests `/limited` (a chart bound
to a Time Range longer than it allows), `/ownrange`, `/pinned` (a tile beside a saved chart's
page), `/switch` (a chart whose configuration two buttons switch), `/pair` (two editable charts,
each with its own `urlKey`, on one saved chart's page), `/late`, `/longtext` and `/themed` (colours set in a component's style); and the dev
gateway's PowerChart Ultra page at
<http://localhost:9188/app/services/powerchart-ultra>.

## Licence

Apache License 2.0. See `LICENSE` and `THIRD-PARTY-NOTICES.md`.
