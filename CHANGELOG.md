# Changelog

All notable changes to PowerChart Ultra. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow semver.

## [Unreleased]

### Changed

- On the TimescaleDB historian, a chart of about a day loads faster when its pens hold too many
  values to draw one by one. It is read from the historian's 5-minute rollups, in 5-minute slices
  instead of one slice per pixel. Each slice keeps its minimum and maximum, so spikes stay visible.
  Zoom in for short events: a gap or bad-quality period under about 10 minutes may not show as a
  gap on such a chart, and a condition's periods start and end less exactly. A value that arrives
  late shows after the historian's next rollup refresh (every 5 minutes).

## [1.5.1] - 2026-12-18

### Fixed

- Fixed **View Not Found** after signing back in when a chart page is missing.

## [1.5.0] - 2026-12-16

### Added

- Change a tag path in **Pen settings**. The gateway checks the new tag before switching.
  The pen keeps its style, custom label and references from calculations and limits.
- For a bound pen, choose another source supplied by the view. If another pen already
  uses it, **Swap sources** shows where both signals will go before you confirm.

### Fixed

- When you zoom out or pan, bound pens keep the readings that overlap the new range
  and show a loading indicator while the view fetches more data. The chart waits for
  the new readings before reporting an empty range.

## [1.4.1] - 2026-12-15

### Added

- PowerChart Ultra and Time Range now use Ignition's Translation Manager for
  controls such as tabs, menus and editor labels. They follow the session
  locale, including when a menu is open. The [English terms](https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/blob/main/docs/translation-terms.txt)
  can be translated individually. Missing translations fall back to English.
- Edit several pens at once. In the Pens tab, Ctrl-click (Cmd-click on macOS) to select pens,
  Shift-click to select a range in the order shown, or tap **Select** on a touch screen.
  **Edit N pens** changes Show as, colour, line width, dash, axis or visibility on the pens
  that support each setting. Different values appear as **Mixed**. Only settings you change
  are applied. Links and saved charts keep the changes.
- A view's own pens (`initial.pens`) take a `line` of `linear` or `step` to start as a line or a
  step line. Without it a pen is a line, as before.

## [1.4.0] - 2026-12-12

**Upgrade notes.** The check of each configuration's tables after the restart adds the columns `tags` and `deleted_by_key` and the index `<prefix>chart_del` to its chart table,
and makes the table `<prefix>chart_view` with its two indexes; nothing is dropped. Each column is added
in a statement of its own (SQLite takes one at a time). On SQLite no index for reading is added to a table
that exists already (so not `<prefix>chart_del` to a chart table from before, said once in the log); a
table made new, the opens table always, gets its indexes with it. Where the translator makes no primary
key (SQLite, DB2), each of the module's tables gets a unique index on its key instead, a table from before
too (`<prefix>chart_key`, `<prefix>owner_key`, `<prefix>fav_key`, `<prefix>view_key`), so a key is
stored once; a star stored twice before is kept once first, and an index that cannot be made (a chart or
claim stored twice) is said once in the log. Where the translator makes text columns with a limit
(`VARCHAR(255)` by Ignition's GENERIC, `CLOB(65536)` by DB2's, `TEXT` on MySQL), a save whose tags, state
or roles would not fit is refused with why, by the widths of exactly the configuration's own table. The
check looks for the tables only where the connection makes them: its own schema, else its own database
(MySQL and MariaDB), so a new database of its own is never taken for another one on the server that has
them. That check may
run as the gateway starts, for every enabled configuration (its status and its charts check its
tables), not only at its first use or its Test Connection: grant the rights before the upgrade. The database account needs `ALTER TABLE` for the columns: without it the configuration
stops with the database's reason on the gateway page and its saved charts do not load until the right
is granted (or the columns are added by hand) and Test Connection is used. Without `CREATE TABLE` for the opens
table, or `DELETE` for the daily removal of old opens, charts keep working and the gateway page or the
Charts tab says what is missing. Without `CREATE INDEX` they keep working too, and a missing index
shows only in the gateway log (once, naming the index), and it is tried again later. The gateway writes
`data/config/local/com.mustrysolutions.powerchartultra/viewer-key`, readable by its own user only (the
key of the keyed codes people are counted as); keep it with the gateway's data. Opens are counted from the first open counted after the upgrade (or the first
list that reads the counts and writes the start, whichever comes first), not from when the table was
made, and the clean-up list is offered 30 days after that. Charts deleted under the version before
in the last 30 days show under **Recently deleted** and can be restored, with the stars they still
had: that version took the deleting user's own star off, and that one does not come back. Who deleted
them was not kept: their owner is told "you or an admin". See the manual's Upgrading page.

### Added

- **A spinner on each loading pen and its load times.** While a pen's data is read, a spinner in
  its colour takes its legend swatch's place (after a quarter of a second), in place of the
  toolbar's Loading; "+N more" spins for a pen it folds away. A legend item's tooltip says the
  whole wait of the pen's last read and the historian's query on the gateway; **View > Load
  times** (also in Chart settings, kept in the browser) writes them after each pen's unit
  (`0.42 s · query 0.35 s`), on a phone in the Pens sheet. A pen's series and bars, once read,
  carry `queryMs`, the historian's reads alone.
- **Chart tags.** Tags replace folders: a chart carries up to 10, set in the Save, Save a copy
  and Rename dialogs with suggestions (the configuration's tags first, then those in use). A
  configuration offers its own (**Chart Tags**, at most 200, without commas) and can keep users to
  those (**Users May Create Tags**, on by default): then the dialog lists all of them, narrowed as
  you type, one tab stop moved with the arrow keys, Home and End (Enter or Space picks and moves the
  focus to the next one, or to the input when the pick took a typed text away; typing puts the stop
  back on the first), and says when there are none to pick; else it suggests 8 and says how many more
  typing finds. In both modes **Rename** lists the chart's own tags it no longer has under "This
  chart's tags" (a folder's from before with a comma too, which typing would split), so they can be
  put back. A text typed while there was an input for it does not stop a save once a configuration
  change took the input away, nor is its refusal said then. A chart saved before shows its folder as its
  one tag. A tag the configuration refuses stops a save with why; a copy says which tags it left
  out.
- **Charts tab grouped by person or tag.** Group by **Person** (the default: each owner once
  under one heading), **Tag** or none; sort by **Name**, **Most viewed**, **Most starred** or
  **Least used**; the browser keeps both. Click several tags to see the charts that carry them
  all; the text filter looks in titles, tags and owners, once typing pauses. The first 12 tag chips
  show (the picked ones always), and **N more** shows 50 more a click. A group shows its first
  20 charts (**Show more** draws 200 more at a time, the focus on the first of them) and the first 30 groups show (**Show more groups**), so 5,000 charts with
  10 tags each stay quick. While the open counts cannot be read, **Most viewed** and **Least used**
  are disabled with why and the list is sorted by name; a chart whose counts are not known yet comes
  last in both. Tag suggestions offer only tags a save takes.
- **How often a chart is opened.**
  - Each row in the Charts tab shows the chart's opens in the last 30 days, how many people opened it
    and when it was last opened. Its eye (or **Usage…** in the chart menu) shows its opens per week
    over 26 weeks.
  - An open counts once the chart reached the browser. The same person opening the same chart in the
    same minute of the clock (UTC) counts once, whatever order the requests arrive in; the first open of a new UTC day always counts. Opens in the Designer never count.
  - A saved chart left on screen in a visible tab sends a daily open about once an hour (a tab in the
    background sends none; one shown again after its hour sends one then), and the gateway counts at most one
    per person, chart and UTC day (by its own clock) when such a request reaches it, so a display left open
    is not taken for a chart nobody opens. All anonymous sessions together count as one person.
  - People are counted, never named: each is kept as a keyed code whose key stays in the gateway's local
    data, never in the chart database.
  - Opens are kept 400 days in a new table, `<prefix>chart_view`, made automatically. Old days are removed
    after opens are counted; when that fails, the configuration's status on the gateway page says why.
  - Counting holds a chart up by about a second at most where the driver honours the statement timeout
    (the read of which table its open goes in, beside the chart): a chart database that is slow or down loses only its own opens, and the clean-up list
    warns when opens may be missing. When the open counts are busy (two charts loading together, or a
    clean-up list being read), the list and the opens dialog read them again after about 3, 10 and 30
    seconds; meanwhile the list keeps the counts and sort it showed, and each row keeps its opens eye.
  - The list, the opens dialog and the clean-up read when counting started with their counts, from the
    table the connection reaches then, and an open is counted in the table its chart was read beside: a
    connection set to another database, or a table emptied in place, shows its own counting start at once.
  - When the gateway cannot record when counting started (for example, the database user may not insert
    into the opens table), the list and the opens dialog show no counts and say why, and the clean-up list
    is not offered.
  - **My charts**, the ungrouped list and the clean-up list show their first 20 charts with **Show more**,
    as a group does.
  - For integrators: the list gains `opens30`, `viewers30`, `lastOpened`, `createdAt`, `ownerKey` and
    `tags` per chart, `countingSince`, `usageBusy`, and by the gateway's clock `unusedSince`, `unusedFrom`
    and `cleanUpReady` (whether the clean-up list is offered yet); `charts.usage` reads a chart's weeks under the same checks as
    opening it (`busy` when another read held the counts); `charts.open` with `shown` and `daily` (a chart
    left on screen in a visible tab, sent about once an hour) is counted at most once per person, chart and UTC day by the
    gateway's clock, and answered as any open.
  - Typing a tag with an input method (Japanese, Chinese, Korean): Enter or a comma that picks a
    candidate no longer adds the tag; a comma, full-width or ideographic too, ends it once committed.
- **Rows in two lines, with a menu.** Each row of the Charts tab has the visibility icon, the title,
  the star and ⋯ on its first line, at the same place on every row, and under the title the owner (when
  not grouped by person), its tags on one line ("+n" for the rest, all in the tooltip) and its opens
  ("6 opens", a link to its opens per week; left out at 0). The row's ⋯, on every device, has **Copy
  link to chart** and **Usage…**, and for its owner and the admin role **Rename…**, **Share…** and
  **Delete** (last). Rename and Share from a row change that chart as listed, also while another is on
  screen.
- **Hide people, close groups.** Grouped by person, each heading opens and closes its charts and a
  person's ⋯ hides or shows them; hidden people move to **Hidden people (n)** at the end of the people,
  closed by default, and a filter says how many of their charts match. Favourites, the chart on screen
  and the admins' clean-up list are not affected. The browser keeps both per configuration and user.
  For integrators: each listed chart and favourite carries `personKey`, a code of its owner that stays
  the same over gateway restarts and differs per viewer.
- **Delete from the list.** Owners and the admin role delete a chart from its row's ⋯ menu in the Charts
  tab (which works from the keyboard as the toolbar's menus do); the chart on screen is deleted as the
  chart menu's Delete does. For the admin role the list's second section is headed **Other people's
  charts**.
- **Clean-up list for admins.** **Not opened in 90 days** reads the charts nobody opened or saved
  since from the gateway (`charts.list {unused: true}`), the least recently opened first, as one
  list with each chart's owner, last open and last save; a chart whose open still waits to be counted
  is left out. It shows its own answer whatever the list or the favourites came to, is read again
  when the list fails, and the refresh button reads it again after the list. It is offered once opens have been
  counted for 30 days, on the gateway too, read from the database the connection reads now (before
  that a line under the filters says from when); while it is on, its chip says the cut-off its answer
  was read for (`unusedSince`). When opens could not be
  counted since then, as far as the gateway knows (best effort: kept in the opens table with the next
  open counted, so a restart before that forgets them), the answer says since when (`opensLostSince`)
  and the list and the delete's dialog warn that such a chart may have been opened; Restore is the way
  back. A delete from it names the time the list was read (`listedAt`) and is refused, best effort,
  when someone else opened the chart since (the admin's own opens do not count); as `stale` when the opens it was built from are
  gone (the table counts afresh since it was read, wiped or made again); the list is then read again.
  The chart menu's **Delete** of a chart that the clean-up list on screen shows is checked the same
  way. While the chart tables are being checked again after a database error, the clean-up list and
  its delete answer busy (nothing changed, try again in a moment) and start that check on the gateway's
  own, with its usual timeouts, one at a time, so the next try goes through. Once on, it
  stays on until the user turns it off, counting is too young or the admin role is gone, also when a
  list could not read its counts this time; a change of the configuration taken in place and closing
  the side panel put it away. Its 30 days are read from the opens table as it is then, so a table
  wiped or made again counts them again; a table found gone is made again by a count a minute later.
- **Recently deleted.** The Charts tab lists the charts deleted in the last 30 days (a user's own,
  every one for the admin role), also under the clean-up list, its count on its heading, 500 at a
  time with **Show more** (`charts.deleted {after}`, `more`; a list read again keeps as many as it
  shows when answered, a page Show more added meanwhile included, and Show more asked while the list
  is read again waits for it and reads on after the row it then ends with). Each row shows the chart's tags and says who deleted it ("you" by identity provider and user name, kept in the new
  column `deleted_by_key`; the user name to an admin, else "an admin", to the owner of a chart
  deleted before that column "you or an admin") and has **Restore**, which
  brings back the deletion it shows whole, stars included, as a new revision saved by the one who
  restored it (`charts.restore {id, deletedAt, revision}`, refused as a conflict when the chart was
  deleted again or changed since, or once its 30 days ended before the write). It stays shown when
  the list of charts fails. Restored from the keyboard, the focus moves to the next row's **Restore**,
  else the one before, else the heading; a restore that failed puts it back on its own **Restore**, or
  on the next row's when the list read after it no longer has the row, and never takes it from another
  control, nor once the list read after the failure failed too or came 5 s later. Each **Restore** is
  named for a screen reader by the chart's title, owner, tags, the time it was deleted, to the
  second (with the UTC offset when that time happens twice as the clocks go back), and until when it
  can be restored; the row says the same, the deletion to the second and the end with its time
  ("Restorable until Sun 10 Jan 2027 09:00", with the UTC offset when that time happens twice), and
  its tags are a list. Once that end passes (a panel left open
  overnight), its **Restore** is disabled with why: `charts.deleted` answers with the gateway's `now`,
  and the browser counts down what that clock said was left on its monotonic clock, each page of
  **Show more** by its own `now`, so a computer clock running ahead or behind changes nothing. Opened
  again 5 minutes or more after it was read, Recently deleted is read again, unless a read of it, or a
  page of **Show more**, is on its way (the gateway still decides). A restore or an Undo that timed out says only that it may still have been made; the lists
  read again show where the chart is. **Restore** is offered for 30 days; the deleted chart's row
  stays in the database after that (it is not removed). The chart table gets the index `<prefix>chart_del` on `(deleted_at)`,
  made by the store's check of its tables in the first use after the upgrade, but not on SQLite,
  where building it would hold every chart write: the log says once that it is missing. A restore
  forgets who deleted the chart. **Clear removed** under Favourites leaves the stars of charts that
  can still be restored, as the gateway's clock says. A delete keeps the
  chart's row and every star, and its toast has **Undo**, saying the chart is also in Recently deleted
  for 30 days (`charts.delete` answers with the `revision`
  and `deletedAt` of the deletion), also when another chart was opened before the answer: Undo
  restores and replaces nothing on screen; while the deleted chart's copy is still on screen (deleted
  from the chart menu or from its row) it becomes that chart again, edits kept and marked Changed.
  **Restore** in the list does not do that: open the restored chart from the list.
- **An axis of one pen is named after it.** Its title is the pen's name with its unit
  (`Flow (m³/h)`), shortened to the room it has, after a square in the pen's colour, as its line has
  (title and labels keep the theme's text colour, readable whatever the pen's colour); in one plot the axis nearest the plot writes its title inward, over the plot. An axis
  of several pens still says its unit.
- **Line width and dash.** A pen's settings set its line's width (1 to 4 px) and dash (solid,
  dashed or dotted; Automatic as before), drawn on the chart and its legend swatch, kept in the link
  and a saved chart; a view's `initial.pens` take `width` and `dash` too.
- **Type an axis's Min and Max.** A pen's settings (Place) have **Axis min** and **Axis max** for
  the pen's axis. The scale applies when you leave both fields, press Enter, close the editor
  (including Escape) or switch pens. An empty field keeps its current value. If the range is invalid,
  the editor explains why. Links and saved charts keep the scale. Choose **Automatic** to reset it.
- **Count in the range brush.** The table's **Columns** menu offers **Count**: how many values are
  stored in the brush, bad ones too (`count` in the `brushColumns` prop). Of aggregated data it is
  left empty with why, as Sum is.
- **Limits from a pen.** Each level of a pen's limits can follow another pen of the chart: drag it
  onto the level, or pick it. The level then steps with that pen's values over time, so a bound pen
  fed by a product table or a setpoint tag with history gives the limit that applied then, not the
  tag's setpoint now. The pen it follows is hidden, so the chart does not show it twice. The colour
  beyond a limit, the x-trace's `▲ Hi`, bars and the range brush check against the level at that
  moment. Kept in the chart state as `limits.pens`.
- **Reference periods in Capsule Time.** A period of the condition can be pinned as a reference
  (a golden batch), kept by its name whatever range the chart shows later, and drawn from the same
  start as a thicker dashed line in each pen's colour. Only a period with its own start and end is
  pinned: not one the range cuts, one that starts or ends where the condition has no value, or one
  known only roughly from aggregated data. Up to three per view, kept in the chart state
  (`view.refs`).
- **Chain View and Capsule Time from the view's props.** The `view` prop opens a view of a
  condition from the page (a click in a list of batches): its condition by name or defined there with
  its tags, the periods to show (the range moves to cover them) or the latest so many, and the
  reference periods. The sample project's `/runs` page shows it.
- **Time beyond limits in the range brush.** The **Columns** menu offers **Beyond**: how long the
  line is past a limit in the brush, its share of it and the outermost level passed (`beyond` in the
  `brushColumns` prop).

### Changed

- **Fewer historian reads per pen.** A pen that likely has more values than it draws raw (its tag
  stores often enough, or its last read on this chart came aggregated over a range no longer) is
  read aggregated at once, without counting its values first: the read's own slice counts decide,
  and it is still read raw when they show it fits. On the Core historian a raw read takes the
  minute before its range with it (as long as the range when that is shorter), which gives the value held into the range and what the
  historian holds up to its end, where two more searches were made before (the TimescaleDB
  historian gives that value with the range itself). A session now reads up to 6 pens at once (3 before),
  of the gateway's 8 query threads, and the chart reads its lines 100 ms after a zoom or pan
  settles (200 before; bars still 200). What a chart draws is the same.
- **A long range draws in two steps.** On a range that is not live, a pen whose line is read
  aggregated first gets a quick line (its averages, minimums and maximums, without the share of good
  that tells bad and uncertain data, which is most of the read on the Core historian), drawn lighter
  while its spinner keeps turning; the line with its quality replaces it once read, as it was drawn
  before. A read that fails as a whole puts back what the pen showed; a pen whose own answer is an
  error shows the error. Calculated pens and conditions wait for their inputs' own lines.
  The Core historian's quick read carries the Count, which tells a slice with nothing stored and
  decides whether a long range is read aggregated at all; the TimescaleDB historian's needs none, so
  a line it is likely to aggregate is read in one step as before. A historian of no known type, and a
  gateway before 8.3.3 (which reads each aggregate on its own), read as before, as does a read that
  waited long for its turn or is made again after one that did not come through. Its quick line is
  only drawn, never read as a value: it has no x-trace box of its own (the phone readout says
  "loading…"), the Pens tab says the pen loads, no limit colour, bad-quality band or value past the axis
  is drawn on it (as bars it is lighter too), a step lane or a view of a condition never shows it, and
  calculations, conditions and the range brush leave it out. A tag check after the quick read that is
  not answered in time leaves the quick line out and lets the read go on. A refresh of a range already
  on screen (a range ending later than now, every 30 seconds) keeps its line until the new one comes.
- Deleting a chart no longer takes the deleting user's own star off: a restore brings every star
  back with the chart.
- The Charts tab's **By name** and **Most starred** toggle is now the **Sort** choice, and a
  chart's summary sends `tags` instead of `folder`. A chart saved before tags shows its folder as
  its one tag until it is saved with tags; a request from an older browser that still sends
  `folder` saves it as a tag only if it passes the tag rules (at most 40 characters, no comma),
  else the save is refused with why. An empty `folder` leaves the tags as they are, and a change
  that sends a `folder` without `tags` never replaces the tags a chart has: it only gives a chart
  without tags its tag.

## [1.3.0] - 2026-12-10

Conditions with Chain View and Capsule Time, reworked calculated pens, and a range brush with
statistics. The details are below the screenshots.

**Range brush**

![Two range brushes with each pen's statistics under the chart](https://raw.githubusercontent.com/Mustry-Solutions/ignition-powerchart-ultra-module/v1.3.0/site/src/assets/range-brush.png)

**Calculated pen editor**

![The calculated pen editor: inputs with their names, the expression and its result](https://raw.githubusercontent.com/Mustry-Solutions/ignition-powerchart-ultra-module/v1.3.0/site/src/assets/calculated-pen.png)

**Condition**

![A condition's periods as a lane above the plots](https://raw.githubusercontent.com/Mustry-Solutions/ignition-powerchart-ultra-module/v1.3.0/site/src/assets/condition.png)

**Chain View**

![Chain View: the pump's runs end to end](https://raw.githubusercontent.com/Mustry-Solutions/ignition-powerchart-ultra-module/v1.3.0/site/src/assets/chain-view.png)

**Capsule Time**

![Capsule Time: each run of the pump from its start, in its own colour](https://raw.githubusercontent.com/Mustry-Solutions/ignition-powerchart-ultra-module/v1.3.0/site/src/assets/capsule-time.png)

### Added

- **Range brush.** A third drag tool beside Box zoom and Pan marks a span on the chart, and a
  table under it gives each pen's statistics there: Min, Max, Avg, Delta, First and Last by
  default, and Median, Std dev, LCL, UCL and Sum from the table's **Columns** menu (the new
  `brushColumns` prop sets a view's default). Up to 6 brushes, each with **Zoom to**; the chart
  keeps its range. The numbers come from the data the chart holds, never an extra gateway read:
  on aggregated data the spread-based columns stay empty and say why, so zoom in for the stored
  values. Step lanes and text pens give their state at each edge and the number of changes. The
  table takes at most about a third of the height, scrolls beyond it and drags to another height.
  Brushes go with the chart's link and saved chart, and are shared over a sync group.

- **Calculated pens, reworked.** A calculated pen is added from the Pens tab's **+ Add…**
  (no longer from the Tags tab) over any number of pens on the chart, or none for a constant
  such as a set point line. Expressions use Ignition's expression language (`+ - * / % ^`,
  comparisons, `&&`, `||`, `if`, `abs`, `min`, `max`, `round`, `sqrt`, `pow`, `log`,
  `coalesce` and more), with trend functions of their own: `derivative`, `delta`, `previous`
  and `movingAvg`. Each input has a name the expression calls it by (`{PumpSpeed}`, the tag's
  own name with its case), which you can rename (the expression follows); drag an input, or a pen
  from the pen list, into the expression to insert it. The editor lists every function with an
  example and shows the result on the chart's data as you type. A pen used only as an input can
  be hidden and is still read. Over aggregated data each slice's lowest and highest value are
  carried through as a band, said as "from aggregated data, zoom in for raw".

- **Conditions.** **+ Add… > Condition** makes an expression that is true or false, such as
  `{PumpStatus} = "Running"` or `{Flow} > 80`. Its periods (capsules) are a thin lane above the
  plots with a light shade over them; periods shorter than a minimum are left out and gaps shorter
  than a bridge joined. A period still open on a live chart grows as values come. Exported, a
  condition is a column of 1 and 0.

- **Chain View.** A condition's periods only, end to end: the time between them is cut out, and a
  narrow grey band says how much ("1 h 30 min cut"). Each period's start is labelled with its date
  and time. The x-trace, notes, alarms and range brushes keep their real times, and zoom and pan
  work along the chain.

- **Capsule Time.** A condition's periods laid over each other from their start, on an axis that
  counts from it ("+1 h"), to compare runs. Each period is a solid line in a colour of its own,
  the same on every pen; a swatch beside each period in the Pens tab changes it. Show the last 3,
  5, 10 or 20 periods, or tick the ones you want.

  Both views are tucked away until a chart has a condition: on the condition's row in the Pens
  tab, and in the **View** menu (**Compare with > Capsule Time** and **Time > Chain View**). While
  one is on, a chip beside View says so, and its **✕** goes back. The view, its periods and their
  colours go with the chart's link and saved chart. A period that was already true when the range starts is
  left out of both views, since its start is not in the range.

### Changed

- **The drag tools are one control.** Box zoom, Pan and Range brush form one segmented control
  in the toolbar, the tool in use filled; on a phone they are a choice in the **⋯** menu.
- **Calculated pens saved before** keep working: their old references and functions are read
  as before.

## [1.2.2] - 2026-12-09

### Added

- **Hide tags without history per chart.** The component's `hideTagsWithoutHistory` prop sets
  for one chart whether its tag browser and search leave out tags that store no history, so one
  view can list realtime tags while another lists only tags with history. `true` or `false`
  overrides the configuration's Hide Tags Without History either way; any other value, such as
  `null` (the default, and what a view from before has), follows it. Only what is listed changes:
  the browse roots, excluded paths and allowed historians still decide what a chart may show and
  read. The gateway reads the prop as it reads `configuration`, so a write from the browser is
  ignored.

## [1.2.1] - 2026-12-09

### Added

- **A dark theme.** Set `theme` to `dark` on a chart or a Time Range component for the dark
  theme; `light` stays the default, so existing views look as before. Bind it to the session's
  Perspective theme to follow it.
- **Every colour is a CSS variable.** The toolbar, panels, menus, editors, time picker and the
  chart itself (grid, axes, limits, alarms, notes, step lanes) take their colours from `--pcu-*`
  variables. Set one in the component's `style` or in a stylesheet and it wins over the theme's
  value, on the chart too. Ten main colours cover most changes; the hover, soft, line and text
  shades of the accent, critical and warning colours are mixed from them, so setting
  `--pcu-accent` alone recolours its shades as well. The README lists them all with their light
  and dark values (Themes and colours).

## [1.2.0] - 2026-12-07

### Added

- **Builds for the Ignition 2027 beta.** Ignition 2027 does not load modules built
  for 8.3, so a separate build against the 2027 beta SDK is published as a GitHub
  prerelease named `BETA for Ignition <version>`, for testing the beta only. On
  2027 the configuration checks use the platform's new way of refusing a
  configuration, so a refusal reads the same as on 8.3, and the tables of a
  configuration on PostgreSQL are found again after they were created (2027's
  PostgreSQL driver hid them from the platform's table check), the gateway page's
  Create Configuration button works, and a value stored with bad quality shows as
  bad in raw history and in aggregated views.
- **Box zoom and pan as two buttons.** The toolbar shows one button per drag tool,
  the one in use pressed, instead of one toggle. A drag with the middle mouse button
  now pans whichever tool is in use; Shift-drag still does the other tool.
- **Hide tags without history.** A gateway configuration can leave tags that store
  no history out of the tag browser and search (Hide Tags Without History, off by
  default). Off, they are listed as before, marked live, for their live values.
- **An unsaved chart survives signing in.** Perspective's sign-in loads the page
  again without the chart in the address, so a chart built before signing in was
  lost. The chart of an anonymous session is now kept in the browser tab and opens
  again once signed in, within 10 minutes.

### Fixed

- **Hover values beside a pinned trace.** Between a pinned x-trace and the edge of
  the chart, the hover trace showed no values when its boxes did not fit in the room
  up to the pinned line. They now reach past it wherever they cover no pinned value.
- **Save and Delete in white.** A rule that gives every button the chart's text
  colour outweighed the white text of Save and of Delete in its confirmation, and the
  blue of a pressed button.
- **Aggregated lines and bars on Ignition 8.3.0.** On 8.3.0 a history read of
  several aggregates of one tag returns its columns in an order of its own, so a
  long range could show a mean that was a minimum, a band from the wrong values,
  and every empty slice before the first stored value as bad quality. On releases
  before 8.3.3 each aggregate is now read on its own, and a slice with nothing
  stored shows as bad only when the value held through it was bad.

## [1.1.1] - 2026-12-04

### Fixed

- **Runs on every Ignition 8.3 release from 8.3.0.** 1.1.0 required 8.3.6. The
  module now declares 8.3.0 as its minimum and is built against the 8.3.0 SDK.
  On 8.3.0 and 8.3.1, which lack the platform's validating resource actions, the
  configuration checks (names, table prefixes, limits, the Switch Chart Storage
  confirmation, renames) run in front of the platform's own actions, so a
  configuration is refused with the same reason as on later releases.

## [1.1.0] - 2026-12-04

### Added

- **Responsive live delivery.** Set `liveDelivery` to `responsive` on a chart to
  send tag changes as they arrive, grouping bursts into at most ten deliveries per
  second. The chart keeps the original sample timestamps. Batched delivery remains
  the default.
- **Navigation in clean charts.** Set `cleanNavigation` to `true` to pan by dragging
  and zoom with Option-scroll, Alt-scroll or a touch pinch. Normal scrolling still
  moves the page. Reset range returns to the time range from before navigation,
  including Live if it was active.
- **Tag path exclusions.** A gateway configuration can exclude absolute tag paths
  and their descendants from browsing, search and tag-backed pens.

### Fixed

- The tag browser hides Ignition's `_types_` UDT definition tree. UDT instances
  remain browsable.

## [1.0.0] - 2026-12-01

First release: a Perspective trend component for Ignition 8.3, free and open source
(Apache-2.0), with a gateway page for its configurations. The README describes every
feature and setting; this is what v1.0.0 holds.

### Added

- **Trend component** (`PowerChart Ultra`) on Apache ECharts, and a **Time Range**
  component whose range charts follow.
- **Tag tree and search** inside the configured browse roots, with an "on the chart"
  mark; tags added by ticking or dragging them onto the chart.
- **Any historian**: tag pens read through the 8.3 tag history API (Core, SQL
  Historian, TimescaleDB, Factry and others), raw as stored, aggregated to the chart's
  width with a min/max band when a range holds more than the chart can show.
- **Bound pens**: SQL, LIMS, lab or calculated data bound into a pen, as rows or a
  dataset, with quality, min and max, and pen settings in the binding.
- **Calculated pens** (derivative, delta, offset, scale, sum and more) and **period
  comparison** (a day, week or year earlier, or from starts of your own).
- **Plots and axes**: one plot, a plot per unit, a plot per pen or plots set by hand;
  per-unit axes left and right, auto-ranged on the visible pens, with manual scales.
- **One time model**: quick ranges, relative expressions (`now-6h`, `now/d`), a
  calendar, live mode that appends without resampling, zoom, pan and their history.
- **X-trace** with values in each pen's unit and format, a phone readout, and a legend
  under the chart.
- **Step lanes** for Boolean, string and state pens with state colours; **bars per
  period**; **limits** (HiHi, Hi, Lo, LoLo) from the tag, the binding or the chart.
- **Data quality and gaps** shown clearly: bad quality as a red band, nothing stored
  as a break, live values that never jitter.
- **Alarms and notes**: alarm periods from an alarm journal, and notes stored as
  historian annotations that scripts and other charts see too.
- **Saved charts** with folders, sharing (private, everyone, roles), favourites, a
  "changed" mark, revert and delete; the whole chart also in the link.
- **Export** to CSV and Excel: every stored point over the range with real timestamps.
- **Synchronised charts** on one page, a **clean display** for dashboards and a
  layout that works on a phone.
- **Gateway page** (Services > PowerChart Ultra) on the platform's own resource
  components: named configurations with database connection, table prefix, roles,
  browse roots, allowed historians and limits, a status per configuration and Test
  Connection. Tables are created and kept up to date on any database Ignition supports,
  and a change applies to open charts without a restart.
- **Access checked on the gateway** for every request: the user from the session, tag
  paths inside the roots, the tag's own read permissions, and chart titles never told
  to someone who may not read the chart.
- A **sample project** with trend, dashboard, batch and synchronised-chart pages.
