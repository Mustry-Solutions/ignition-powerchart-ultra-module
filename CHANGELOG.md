# Changelog

All notable changes to PowerChart Ultra. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow semver.

## [Unreleased]

### Gateway: review round 32

- A rename reads the configuration's chart table again and judges its owner row as stored then.
  Before, once its tables were checked, an enabled configuration whose table was claimed before
  keys under its name in other letters (`plant` on a table claimed as `Plant`) could be renamed:
  the check left that claim without its key but noted it as keyed, and the claim was left to a
  name no configuration has. Such a rename is now refused, saying to rename it to `Plant` first.
- A running configuration renamed in other letters only (`plant` to `Plant`) runs under its new
  name. Before, it ran on under the old one, so its chart table's claim from before keys never
  took its key, and the rename that advice asks for did not help a running configuration.
- On the TimescaleDB historian, the search for the last value before a range reads nothing raw in
  a window with nothing stored, as round 31 meant: through the platform such a window's Count
  comes as a row of no value, not as no row, so each such window was still read raw. Each window
  is counted through its last millisecond, since the historian's Count leaves a value stored at
  the read's end out, so a value stored exactly at a range's end still counts as held.
- Internal: the dead late answer for note writes on the work queue is gone (note writes go on the
  read queue, which already says that a note may still be stored).

### Gateway: review round 31

- A note store or removal still running at the gateway's deadline is answered with a timeout that
  says it may still have been made and to look at the notes list before trying again, as the
  browser says when it stops waiting itself. Before, the plain timeout ended the browser's wait and
  its warning, and a retry could store a second note.
- A save, rename, share, delete or star records its acknowledgement the moment its statement
  succeeded, before the statement and connection are closed; a failure closing them is logged
  under a reference. Before, such a failure after a successful insert answered as a storage
  failure, and Save a copy asked again stored a second chart.
- On the TimescaleDB historian, the search for the last value before a range reads nothing raw in
  a window with no Count row (nothing stored there). Before, a tag with nothing stored in the year
  before cost about 80 raw reads per pen per load.

### Gateway: review round 30

- The module's tables are named in lower case in its SQL, as they are created. A table prefix
  with capitals (`Line1_`) failed on a database that compares table names with case (MySQL and
  MariaDB on Linux): the tables were made as `line1_chart` and read as `Line1_chart`. On
  PostgreSQL, SQL Server, Oracle, H2 and SQLite the name is the same table as before, so an
  install with such a prefix keeps its charts.
- Reads and writes are answered apart. A write records its acknowledgement the moment it is made,
  before the reads that complete its answer: a save whose star, or a star whose count, could not
  be read by the deadline is answered as saved, not "may still have been made". A note stored or
  removed while the component switched to another configuration is answered as stored (before,
  `stale`, and a move that was not complete lost its `incomplete`). A failure while the final
  grant of a write's answer is asked (the configuration switched at that moment, say) answers it
  as made too.
- A saved chart that was stored but that the user may no longer read is answered by its id alone,
  `{chart: {id, hidden: true}}`. Before, an admin who lost the admin role during a save of someone
  else's private chart got its title, folder and owner back.
- A `SecurityException` from the platform is told by a reference to the gateway log; only the
  module's own refusals go out with their text.
- The release's sample project ZIP holds the example views only: `Late`, `LongText`, `Limited`,
  `OwnRange`, `Pair`, `Pinned` and `Switch`, there for the end-to-end tests, stay in the
  repository and are left out with their pages (`ops/sample-zip.py`).

### Gateway: review round 29

- A saved-chart answer is put together right before it is sent, under the grant then: a chart list
  or an opened chart whose chart table, configuration or user changed after it was read is refused
  as stale. Before, the list was checked before its summaries were put together, and a
  configuration switched to another chart table meanwhile still sent titles of the old one. A
  configuration's problem is cleared by a list only after its answer has gone, and only while
  that configuration still runs with the chart database that answered.
- A save, rename, share, delete or star that was stored is answered as stored. Before, a change of
  the configuration or a sign-out right after the write answered it as stale, and a save after
  which the user could no longer read the chart as a failure; the chart's summary now comes back
  without its state (`hidden: true`). A save still running at its deadline says that it may still
  have been made, not "try again".
- A historian note whose stored text is longer than 1,000 characters (written by a script, say,
  and shown cut) is neither changed nor removed from a chart: refused with why, read in the note's
  turn. A move asked again keeps the note at its old time when its text grew so meanwhile.
- A chart's owner name is cut to its column (255 characters and 255 UTF-8 bytes); a username or
  identity provider name longer than its column is refused when saving or starring, never cut.
- The release workflow passes the signing secrets to the build through environment variables.

### Gateway: review round 28

- A notes answer gives a note stored without an id (by a script, say) the id null; before, every
  such note had the empty id, so the chart took one for another, and a save of it stored a new
  note.
- A notes answer carries at most 1,000 characters of each note's text (the most a chart writes),
  a longer one marked `cut: true`, and at most 2 MB of note text in all, the newest notes first
  (those on screen before the margin), `truncated` saying the rest were left out. Before, a
  thousand long notes went out whole.
- A bars answer's last permission pass ends by the request's own deadline: a pen that timed out
  there no longer gives the pens read before it 5 s more past the deadline. Data whose pass
  cannot end in time is answered as a timeout.
- A note added, changed or removed is answered as done once the historian stored it. Before, the
  configuration was asked again after the store: an edit of it or a sign-out meanwhile answered
  the stored note as refused, and the chart's next try stored it a second time.
- A configuration's problem cleared by a status check or a successful use is replaced under the
  same lock as an applied change, so an edit applied at that moment is never undone by it.

### Gateway: review round 27

- A note write (an add, a change, a move's two writes, a removal) takes its place with its tag's
  historian first, then reads the tag's permissions and historian again, then the last check and
  the deadline, then writes. Before, it read the tag before its place, and with no historians
  named that place can wait for a tag read: Read Permissions tightened meanwhile still stored.
- `init` tells the configuration's read revision (`readRevision`, a hash): another once its
  browse roots, allowed historians or alarm journal change, or its settings become valid or not;
  the same for a description, a limit, a state colour or a role.
- A configuration kept from saving (a chart table another configuration keeps or shares) is
  reported changed to its charts only when its problem or settings change; before, its charts
  were told `configChanged` on every edit of any configuration.
- `ops/changelog-notes.py` exits 1, saying why, when the notes it would print pass 120,000
  characters: GitHub refuses a release body past 125,000.

### Gateway: review round 26

- A move of a note asked again (its first answer lost, or its removal of the old note not done)
  could remove the old note while another session removed the new one: both were gone, and the
  move said it was done. Now a removal of a moved note waits for a move asked again of the note it
  replaced, the other way round too, and the move asked again removes the old note only while the
  historian lists the new one; else it keeps the old note and says the move is not complete.
- Bars of days, weeks or months counted across a date the time zone skipped (Pacific/Apia,
  30 December 2011) no longer shift every later period by a day: each period starts on its date
  counted from the one before, as the browser has it, and only then becomes an instant.
- A chart open on a configuration that is edited, enabled, disabled or renamed is told so
  (`configChanged`) once the change has applied, and reads its configuration again; before, it kept
  the settings it started with (state colours, pen limit) until it was opened again. Its `init`
  answer also says which chart table the configuration uses (`chartTable`, a hash).
- The chart list's second read of the charts saved meanwhile (a list of more than one page) keeps
  at most what it can still list, as it reads, and stops once the rest cannot hold a chart it
  lists. Before, it kept every chart saved in those two minutes (a bulk save of thousands, say)
  and sorted them all.
- A live value refused as `Bad_Unauthorized` now stops its pen as `Bad_AccessDenied` does: the
  same two refusals as the check before the subscription.
- The release workflow publishes only for a pushed tag that is exactly `vX.Y.Z`, under that
  tag. A manual run builds and signs only, whatever it is given (its `dry_run` input is gone):
  before, a manual run with `dry_run` off published, under the branch's name as the tag.
- A timer cancelled before its time (a request answered before its deadline) leaves the gateway's
  scheduler at once instead of staying queued until its delay.

### Browser: review round 32

- The pen editor refuses, with why, what a saved chart or a link would not keep: a 13th plot set
  by hand, a state colour for a state longer than 300 characters, a 51st state colour on one pen.
  Before, a 13th plot opened again merged into the 12th, and a colour on a state longer than 100
  characters opened in its automatic colour. A chart opens with what it holds: plots set by hand
  past 12 (a chart that has them keeps them and moves pens between them) and state colours of any
  state a lane shows (up to 300 characters, the longest text a chart keeps).
- A state colour is kept under the state's value (`1234`), not the text the lane shows (`1,234`
  with a number format), so a colour set on a numeric state applies. A colour set on an older
  chart under the shown text gives way to the value's when it is set again.
- A manual axis scale belongs to its plot: with a plot per pen or plots set by hand, a wheel or a
  drag on one plot's axis scales that plot only. Before, two plots of one unit (`bar`, one near 10,
  the other near 1,000) shared one scale. A chart scaled before keeps its scale on every plot of
  that unit until one of them is changed.
- An earlier bar of a comparison made from the historian's own sums says so in its x-trace box and
  phone readout row, of that bar's period only, and a comparison whose earlier bars left periods
  out says so in the legend's head. Before, such a bar said nothing, and a period left out looked
  like a period with no data.
- `compareTo` reads a date and time only with `Z` or an offset: `2026-11-20T08:00:00` was another
  instant in each browser's time zone. A date alone (midnight UTC) and epoch milliseconds stay.
- ISO 8601 times take an offset in hours alone (`2026-11-30 10:00:00+01`, as PostgreSQL writes a
  `timestamptz` as text), in bound pens and `compareTo` alike.

### Browser: review round 31

- A historian note is known by its tag and its storage id, as the gateway knows it. Two notes of
  one id on two tags (an annotation copied to another historian) were one note to the chart: a
  click on the first opened the second, and Delete there removed the second.
- A bound pen's `start` and `end` set to `null` are given, not left out: such a pen shows none of
  its rows and says why, and an export waits for it and then refuses with why. Before, a binding
  that cleared both while its next query ran let an export write the rows of the query before.
  Only a pen without either field is complete as it is.
- Bound pen time text is read only as a number or ISO 8601 (a date, or a date and time, a space
  for the `T` too): other text, such as `-5` or a label, is an unreadable row (the browser read
  `-5` as a day in 2001). A dataset row that is not a list is an unreadable row too, where it
  stopped the chart from drawing.
- A change of the `configuration` prop together with another prop (bound pens, URL key, display,
  sync group, `compareTo`, time zone) in one update no longer loses the other: it is taken once
  the switch has applied.
- The README's bound pen example has its times in one year.

### Browser: review round 30

- A save, rename or share the gateway answers as made but hidden from the user (an admin who lost
  the admin role meanwhile, say) attaches no saved chart and shows nothing of it: a new chart stays
  unsaved, the saved chart on screen is detached and stays as an unsaved chart, and a toast says it
  was done but can no longer be opened by this user. Before, its title and owner could show.
- A chart's own notes are limited where they are added and saved: the note editor adds no 501st
  note, and Save and Save a copy refuse a chart with more than 500, saying how many to remove. A
  saved chart or link with more opens with all of them and says so; before, opening it dropped
  every note past 500, and a Save then overwrote the stored copy without them.
- A list or a check that says the saved chart on screen is gone (no access, deleted, not found)
  takes the same reply order as one that says it is there: an older denial answered after a newer
  confirmation no longer detaches the chart.
- A star, or a note added, changed or removed, that the browser stopped waiting for says it may
  still have been made and where to look (the Charts tab, the notes list), as a save already did;
  a note write that timed out reads the notes again.
- A hex colour has 3, 4, 6 or 8 digits; `#12345` is no colour and falls back to the default.

### Browser: review round 29

- An export counts the rows of every bound pen it needs (numbers too, and the hidden inputs of its
  calculations) against the 20,000,000 points a browser holds before it asks the gateway
  anything; before, only their text was counted, and the historian's pages started from zero.
- What the user may do with the saved chart on screen follows the newest asked of the chart list
  and the check when the window gets the focus back: a check from before a role change that
  answers after the list no longer brings Save and Share back. A switch of configuration starts
  that order again.
- The x-trace of a bar says it may include bad-quality values only when that bar's own period was
  read from the historian's aggregates; a bar a refresh read whole no longer says so because an
  older bar beside it was. The legend keeps the warning while any bar has it.
- A change or removal of a historian note the gateway refuses (such as a note made longer than
  1,000 characters meanwhile) keeps the dialog and its draft with the gateway's message, and the
  chart reads its notes again, so the note shows as the historian holds it now.
- The tag tree and search are their own part of the side panel (`TagTree`, `TagTreeLoader`), kept
  while another tab shows. A folder closed while its children are read stays closed when they
  come; before, their answer opened it again.

### Browser: review round 28

- Historian notes the historian keeps no id for each show as their own note (before, all had one
  key: a click on the second opened the first, and a save stored a new note); they cannot be
  changed or removed on the chart, and say why. A note the gateway cut short (`cut`) ends in an
  ellipsis, says it is longer than the chart shows and cannot be changed on the chart.
- A change of a historian note that can no longer be stored there (note permissions gone, its pen
  left the chart) keeps its draft and says it can no longer be saved; before, Save made it a note
  of the chart beside the one in the historian. Only a new note falls back to the chart.
- The saved chart on screen takes what the user may do with it (own, change, share) from the
  chart list and from the check when the window gets the focus back, its draft and revision kept:
  after a role or configuration change the toolbar no longer offers Save, Rename, Share and
  Delete that the gateway refuses.
- A read for live values the gateway skipped, or a message the chart missed, that came back busy
  or not in time is read again after the backoff while the chart shows the same live span; before,
  what was loaded counted as covering it, so the warning said "Trying again" for good.
- The 5 s clock of a range ending after now reads nothing while a failed read waits for its
  backoff, and never again a range and pens the gateway refused; before, a busy or refused read
  was asked again every 5 s.
- Bars per period keep "made from the historian's aggregates" and "some periods have no bar"
  only with the bars they were said of: once those are read again or out of view, the legend's
  warning goes.

### Browser: review round 27

- A configuration changed in place on the gateway now reaches what a chart open on it read
  before: its tag tree and search start again and its tags' info is read again (a pen refused
  before gets its name, unit and limits once the roots allow it), and a change of what may be
  read (roots, historians, alarm journal; `readRevision` in `init`) reads the history, bars,
  comparisons, notes and alarms again, the chart's pens and settings kept. Before, a narrowed
  root left an excluded tag's curve on screen, and a widened one left a refused pen without its
  name until the chart was opened again.
- A lower maximum range taken in place cuts only that chart: its sync group and its Time Range
  keep their range (before, two charts synced on 30 days both went to 7). The cut is worked out
  from the chart on screen as the change applies.
- A refresh of a range already loaded that the gateway answered busy or not in time (the final
  read once a fixed range's end settled) is read again after the backoff, and its warning goes
  once it comes through; before, what was loaded counted as covering it, so it was never read
  again and the warning stayed.
- An xlsx entry whose making fails aborts its CompressionStream at once.
- The configuration's start, switch and change in place are one class (`ConfigLink`), tested on
  its own.

### Browser: review round 26

- Bound annotations (`annotations`) are shown as historian notes are: the newest 1,000 touching
  the chart's range ("Notes: more not shown" when there are more), each text cut at 1,000
  characters as a chart's own note. A bound pen's and a bound annotation's colour is kept only
  when it is a colour as a pen's is (`#rrggbb`, `rgb()`, a colour's name); before, any text was
  taken.
- A live chart whose every pen the gateway refuses (outside the roots, not readable) no longer
  subscribes again every 20 seconds: the gateway sends no message for it, and the chart now
  expects none. A subscription that failed for now is still tried again.
- A chart's history read that the gateway answered as busy, or that did not answer in time, is
  read again after 10 seconds (then longer, up to a minute), also on a fixed range that never
  loaded; before, only a live chart tried again and a fixed range stayed empty. The message says
  it is trying again, and goes once the data comes.
- An editor (a pen's settings, a calculated pen's draft, comparisons, chart settings) or a dialog
  opened while a saved chart is on its way belongs to the chart still on screen: it closes, and its
  submit is refused, once the saved chart comes. Before, it counted as the incoming chart's, so a
  pen editor opened on one chart could change the pen of the same id on the chart that opened.
- A chart takes a change of its configuration on the gateway page at once (with the gateway's
  `configChanged` event): its pen limit, maximum range, state colours, alarms and who may save,
  share and note, without losing the chart on screen (cut, and said, only when it no longer fits).
  A configuration that is made or removed, or whose chart database or table prefix changed,
  starts the chart again as a switch of configuration does. Before, an open chart kept the
  settings it started with until the page was opened again.
- An Excel export is compressed as each sheet is written, in chunks of about 1 MB, instead of
  every sheet's XML being made whole first (about 190 bytes a numeric row, so 5 million rows held
  about a gigabyte before compression). A browser without `CompressionStream` refuses an Excel file
  past 256 MB and says to choose a shorter range or export CSV.

### Gateway: review round 25

- A text edit, a move and a removal of one note now each wait for the one before over the whole
  gateway, and read the note again in their turn. A text edit made while a move of the same note
  was storing its replacement could write the old note back on the TimescaleDB historian; it is
  now refused as moved meanwhile. A move asked again after its answer was lost is answered with
  its replacement, also once the historian no longer lists the note it moved (before, "not
  found").
- A chart saved while the Charts list is read (by anyone) is no longer left out of that list
  when the list reads more than one page of 500: it moved ahead of where the list was, so the
  list now reads the charts saved since two minutes before it started once more.
- The roles a chart is shared with go in the chart list and an opened chart only to who may
  change it (its owner, an admin). Before, every reader was told them.
- A release tag whose version has no section in `CHANGELOG.md` stops the release workflow before
  it publishes (`ops/changelog-notes.py` exits with why); before, it published placeholder notes.

### Browser: review round 25

- An unsaved chart's link to the second chart on a page (one that does not own the path) opens as
  an unsaved chart. Before, it opened on the saved chart the recipient's `chartId` named, with the
  link's state on top: Save then wrote that state onto the recipient's chart, and a recipient who
  could not read that chart could not open the link. A link of an unsaved chart now says so in its
  entry (`new`); a link made before reads as before, a second chart's entry without a saved chart
  as unsaved.
- Another chart on screen (opened, a link, New, browser Back and Forward, a switch of
  configuration) closes the editors of the chart before: a calculated pen's draft no longer stays
  open and adds or changes a pen of the chart Back went to, also when that chart has the same pen
  ids. A submit from an editor of an earlier chart is refused.
- Live values that come while a pen's history is still on its way are kept up to 20,000 points per
  pen and 100,000 per chart. Past that they are dropped and read again as skipped live values are
  (one history read a few seconds later, and the pen and a message say so when that read does not
  show them stored). Before, up to 500 batches per pen were kept and older ones went unsaid.
- A pen of the view's `initial.pens` with a name, unit, format or colour of another type (a number)
  no longer stops the chart: it follows the rules of a link's pens.

### Gateway: review round 24

- A chart table claimed before keys takes a configuration's key only when the name it records is
  exactly that configuration's and no other configuration has it but for case. Before, renaming
  `plant` could write its key onto the table of `Plant` on the same database, and `plant`'s admins
  then saw `Plant`'s private charts. While the name is shared but for case, or no configuration has
  it exactly, nothing is written and the rename that would write it is refused with why.
- A note moved to a time where a note with the same text already is no longer takes that note for
  its own: it stores a new one and both stay. Only a replacement the gateway itself recorded for
  the same move is reused.
- Moves of one note take one lock over every configuration (by the tag and the note id), and a
  move reads its note again in its turn: two moves of one note to different times store one
  replacement, and a move of a note a move or a delete on the gateway took away is refused as
  gone, also while the Core historian still lists it.
- Test Connection and the favourites of a chart no longer wait on each other with the database
  pool used up: a favourite table tried again takes the store's lock before a connection.
- The owner table is found by its exact name in the connection's own schema: `pcu_owner` no longer
  matches `pcuxowner`, nor a table of that name in another schema.

### Browser: review round 24

- A Time Range writes a live range to its `value`, `from` and `to` to the second (a 90 s range
  is `now-90s`, before `now-2m`), and a fixed range with its milliseconds and, in the hour that
  comes twice in autumn, its offset, so a chart bound to it reads the very instants.
- A fixed range wholly after now (14:00 to 16:00 at noon) is empty until it starts: no history,
  bars or alarms are asked for it (before, a read with its start after its end failed), and it
  is read once it has started. Each comparison is read on its own earlier range beside the
  chart's own read, whether or not that read succeeds, so yesterday's 14:00 to 16:00 shows.
- A chart whose start did not come through (the gateway busy or not answering in time, the
  connection dropped, the chart not started on the gateway yet) says so and tries again after
  10 s, then up to a minute; before, it stayed failed until the page was reloaded. A refusal is
  said as before.
- A dataset bound as a pen's data with columns of other names (`sampled_at`, `ntu`) shows its
  rows: Perspective hands a dataset prop to a component as one object per row keyed by its
  column names, and keys of other names are now taken in their order, the first the time and the
  next the value. Before, every row was skipped.
- A bound pen's quality given as text reads as Ignition reads it: `"192"` as the code 192,
  `"true"` and `"false"` as good and bad (before, as bad).

### Gateway: review round 23

- The chart list reads its star counts and the rows of the charts it answers with in statements
  of at most 1,000 charts each, so a user who may see more than about 2,100 charts gets the list
  on SQL Server too (it takes 2,100 parameters in one statement). Each chart's row is still read
  once and the answer is built from those rows under the grant then; the deadline and the grant
  are checked before every batch, so no batch starts after either.
- A note move reads its tag's read permissions and historian again after it looked up the note
  stored by an earlier attempt, so permissions tightened meanwhile stop it before it writes.
- Moves of one note are made one at a time over the gateway, and the note a move stored is kept
  by its id for 5 minutes: the same move asked again, also from another session and before the
  Core historian's store and forward lists the note, takes it instead of storing another.
- A chart naming a configuration that is disabled, or could not be read, says so (the gateway
  page says why) instead of asking to create it.
- Uses of a chart table that start together create or extend it once.

### Browser: review round 23

- A bound pen's text value of more than 256 characters is cut on the chart as the gateway cuts a
  tag's (its length and the CRC-32 of the whole value after it), so two long values that differ
  only further on stay two states; an export writes it whole.
- A second chart on a page opened from a link that names its saved chart keeps that chart, with
  the link's state, when its own `chartId` binding comes after it opened; before, the bound chart
  opened and the link's state was lost. `Address` alone decides which saved chart a chart is
  asked for, at the start, on a change of `chartId`, a switch of configuration and a pasted link.
- Bars and comparison bars of a pen that said busy or timed out (or whose whole read did) are
  read again on their own after 10 s, then up to a minute, also on a fixed range whose bars have
  all settled; the other pens' bars stay. Before, such a pen kept its error until the chart
  changed.
- An Excel export with a text value longer than the 32,767 characters an Excel cell holds is
  refused before download, naming the pen and the time, and says a CSV keeps the whole value
  (before, Excel had to repair the file).
- A calculation names only its own functions: `constructor(...)` or `__proto__(...)` is an
  unknown function, not a call of something every object has.

### Gateway: review round 22

- The chart list reads the rows of the charts its answer may tell again after the star counts,
  in one statement, and builds its answer from those: a chart made private (or shared with other
  roles) while the list was read is not listed, and a star on it says only why it cannot be
  opened. The request's deadline and grant are checked before every statement after the first,
  the star counts included.
- A text value of more than 256 characters is cut (its length and checksum kept) as a history
  read, a step lane's slices or the live buffer takes it, not only as the answer is written: a
  read of many long texts no longer holds them whole in the gateway's memory. Exports keep every
  value whole.
- Bars read from the historian's aggregates whose every period is left out (one period with a
  Sum and an uncertain Count, say) answer no bars, `incomplete`, instead of refusing the read as a
  historian that "gives no sums"; that refusal is kept for a read whose rows hold no count or
  aggregate at all.
- An export page charges every value's text before it keeps it, the first page's earlier value
  too, so no page holds more than its 8 MiB; a single value longer than a page is refused with
  why, naming its time and the export's range.
- Saved charts, share roles, browse, search, tag info and export starts are answered at their
  request's deadline at the latest (a timeout) even while their call still runs, and give their
  place on the session's work queue back then: a user source that never answers no longer holds
  a session's three places, so its later requests start. A role lookup is waited for 10 s at
  most on threads of its own, so it frees its work thread.
- A place on a session's queue that its deadline gave back while the threads refused its read is
  given back once only (before, the session could run one read too many).
- A request that arrives before the chart has started is answered "not started yet".
- Internal: `java.util` names imported, not written out inline.

### Browser: review round 22

- Copy link of a second chart on a page (one that does not own the page's path) always names its
  saved chart in its entry, also the one its own `chartId` binding asks for, and so does its
  address entry once it holds a state: the recipient opens that chart with the state, whatever
  their own binding asks for (before, they got the sender's state on their own chart).
- A comparison pen whose earlier data said `busy` or `timeout`, or came not at all, no longer
  counts as read: it is read again alone over the same range after 10 s, then up to a minute,
  and said once; a comparison read that failed for such a reason is read again the same way. A
  comparison's read on its way is kept apart from what came through.
- An hour, minute or second (`now/h`) starts in the wall time the instant is in, also where that
  wall time happens twice: in Brussels at 02:30 summer time on 25 October, `now/h` was 02:00
  winter time, after now.
- Internal: the live subscription, its message numbers and heartbeat, and subscribing again are
  a class of their own, `LiveSubscription`; `HistoryLoader` keeps the merge of history and live
  values.

### Gateway: review round 21

- A historian's Count is read one way for the count before a raw read, a line's slices and bars
  (`SliceCount`): a count marked bad or uncertain, positive or not, is no count. A bar period with
  one has no bar and the answer says `incomplete` (before, a positive one made a Count bar or an
  average's denominator); a line slice with one beside a mean is drawn uncertain until its stored
  values tell.
- A session's read queue stays the session's while reads a closed chart left on the query threads
  still hold its places (until they end or their deadline gives the places back): a chart the
  session opens meanwhile shares those three places instead of getting three more.
- The chart list keeps only the charts the user may open, the newest it lists and one more, and
  the starred rows, never every candidate it scanned; it checks the request's deadline between
  pages and answers `stale` when the configuration's permissions or the user's roles change while
  it reads.
- A text value of more than 256 characters goes to a chart (history and live) cut, followed by its
  length and the CRC-32 of the whole value, so an answer of many long texts stays small and two
  values that differ past the cut stay two states in a step lane. Exports keep every value whole.
- A tag path with `*`, `?` or `%` in a folder or tag name is refused (no Ignition tag name holds
  one; the alarm journal reads a path as a `LIKE` pattern). A provider name may still hold `%`.
- Internal: `TableClaims.claim` reads the claim through `claimOf`.

### Browser: review round 21

- After a notes answer that left some out, a zoom or pan to a range not within the part it held
  whole reads the notes again, also when the history needs no read (a fixed range with more than
  1,000 notes zoomed into an earlier hour showed none of that hour's).
- A history read again after some pens were `busy`, timed out or missing reads those pens only,
  while the range, pens and plan are the same; the other pens keep their history and live values.
- An export counts the text of every bound pen the file needs, hidden inputs of a visible
  calculated pen too, against its 100 MB before it reads a tag or makes a calculation.
- Bound pens, annotations and comparison times are parsed again only when their content changes,
  not on every change of another prop (a followed Time Range every few seconds).
- The CSV writes a text value as quoted text, also one that looks like a number (`"001"`);
  numbers, and a large integer's exact digits, stay numbers.
- The xlsx leaves out U+FFFE, U+FFFF and a half of a surrogate pair, which XML does not allow.

### Gateway: review round 20

- A live batch is checked once more right before it is sent, once its values are put together,
  reading nothing: a sign-in or sign-out, a switch of configuration, a configuration that no
  longer allows a tag or levels the session no longer holds drop it, its pens reported failed and
  a message number skipped, so the chart subscribes again and reads its range.
- A moved note's new id is always the answer once the note is stored at its new time: also when
  the request runs out of time or fails before the note at its old time is removed (the answer
  then says the move may not be complete). The same move asked again while the old note is still
  there stores no third note: the note stored before (same tag, times, type and text) is kept and
  only the old one is removed.
- The `notes` request takes optional `focusStart` and `focusEnd`, the range on screen: its notes
  have the 1,000-note allowance first, and the margin around it only fills what they leave.
- The chart list reads its candidates newest first in pages of 500 and stops once it has one more
  chart the user may open than it lists, instead of every candidate at once; star counts are read
  for the charts in the answer only.
- Internal: the chart table's claim (its owner row) is a class of its own, `TableClaims`; no
  constructor or overload kept for tests alone in `SavedChartRequests` and `LiveFeed`.

### Browser: review round 20

- A typed time beside a relative one (From `2026-11-5 8:00` To now, or with a fraction, a `Z` or
  an offset) is kept in the form links and saved charts keep, so the start stays fixed after a
  link, a reload or reopening instead of becoming a sliding window.
- An export takes a bound pen's rows only once the range it gives is exactly the one asked
  (`dataStart` to `end`): after a zoom in, the rows of an earlier, wider read are no longer
  exported. Its columns and calculations are as they were when it started, also when another
  chart is opened while it waits, and a switch of the chart's configuration stops it with a
  toast, asking the gateway nothing more.
- Pens of a history read that answered `busy` or `timeout` (or not at all) are read again after
  the backoff of a failed read, live or not, instead of counting as loaded.
- Skipped live values lose their mark only when a raw read again has stored values from before
  them to after them; otherwise the chart says the history does not show that all were stored.
- A notes read names the visible range (`focusStart`, `focusEnd`), whose notes the gateway
  keeps first.
- A comparison less than a second (or a century or more) before the chart's start is refused in
  the editor, as a link would drop it.
- The note dialog closes once another chart is on screen, and a submit of it is refused.
- A state named like an object property (`constructor`) no longer breaks its colour.

### Gateway: provider-checked tag permissions, a request kept to who sent it, review round 19

- A tag's read permissions are granted only when its tag provider verifiably answered under the
  session's security levels: the gateway reads the tag's name, not its value. A tag on a remote
  tag provider that is down (`Bad_NotConnected`), or one the provider gave no answer for, is
  refused with why instead of read as allowed, also when the configuration names no historians.
  A tag whose device is down is still read; a tag that no longer exists still is too.
- A request keeps the user who sent it (identity provider and username, as the session had them
  when the request arrived) with its configuration selection and deadline. A saved chart, a star,
  a note and both writes of a note move are refused as stale once another user signed in on the
  session (or the user signed out) while the request waited: a delayed Save on a shared station is
  never stored for the next operator.
- The chart list lists 5,000 charts at most, the ones saved last, and says so (`truncated` in the
  `charts.list` answer) when the user may see more.
- A user of no identity provider name lists their own private charts also where the database
  stores an empty owner source as NULL (Oracle).
- A note's time and end lie within the times a chart shows (1 February 1970 to 31 December 9999).

### Browser: one output range for exports and bindings, skipped live values, traces in links

- Output sampling, the export holds and the range bindings read are one part of the chart
  (`ChartOutput`), which an export shares: props.output is held at exactly the range the export
  reads and checks its bound pens against. A bound pen that gives part of a range (a `start`
  with a null `end`), an end before its start or a value that is no time is no longer taken as
  complete: the chart shows none of its rows and says why, and an export waits for it, then
  refuses with why. Only a pen that gives neither `start` nor `end` is taken as complete.
- An export of a range that starts after now says nothing is stored yet, without asking the
  gateway.
- A live batch the gateway truncated (more values than it buffers between two batches) reads the
  history of the range again, once for any number of them, five seconds later; a read that holds
  the skipped values takes the pen's mark away, else the chart says they are not in the history.
- A copied link and the address keep pinned x-traces that differ from the saved chart; the
  Changed mark still leaves traces out.
- A range prop in words without a zone of its own (From and To) moves when the chart's
  `timeZone` changes.
- A pen id from a link or a saved chart is taken only in the form the chart makes them (`p3`,
  `c1`): another, such as `__proto__`, gets a new id, and calculations follow it.
- The Charts tab says when the gateway listed fewer charts than there are, and how to reach
  another.

### Gateway: owner table upgrades, moved notes, range bounds, queues, chart list

- A configuration's chart table is brought up to date (the owner table's new columns added) and the
  configuration's key recorded on its claim through one step, before any claim or key is read, for
  configurations that run and disabled ones alike: a disabled configuration on the owner table of
  an earlier version, renamed, keeps its table also from another configuration reaching the same
  database through a second connection. A rename whose chart table cannot be brought up to date
  (its database does not answer) is refused with why, the claim left as it is.
- Before a moved note's old one is removed, the tag's read permissions and its historian are read
  again (the same historian when historians are named). A refusal there, and a removal that fails
  or comes back with a bad quality, answer the move as done with the new note's id and say it is
  not complete, logged under a reference: a retry no longer stores the note a third time.
- Bars from the historian's aggregates whose every period was left out for a slice it gave no row
  for answer with no bars and say so, instead of "gives no sums per period".
- Every read (history, bars, export, notes, alarms) stays within the times any chart shows, from
  1 February 1970 to 31 December 9999 (UTC) and at most 100 years, also with Maximum Range empty.
- A chart that closes takes its reads still waiting out of the session's queues at once.
- The chart list asks the database only for charts that are not private, the user's own and the
  ones they starred (an admin still reads all), then checks them as before.
- A title or folder path also has at most 255 bytes as stored (Oracle counts a column in bytes),
  and a chart too large to save names the usual causes: many chart notes or long tag paths.

### Browser: dialogs kept to their chart, day starts where midnight is skipped, exact export coverage, Designer

- Save, Save a copy, Rename, Share, Revert and Delete keep the chart they were opened on (its id and
  revision). Once another chart is on screen (opened, new, browser Back or Forward, a pasted link,
  another configuration) or the chart was saved again, the dialog closes and is never applied: a
  Share or Rename left open at browser Back no longer changes the chart Back shows.
- Today, This week, This month, This year, a typed date and a day picked in the calendar start a day
  as the gateway does: where the clocks skip midnight (America/Santiago on 7 September 2025) at the
  first instant after the skip, not at 23:00 the day before; where midnight happens twice at the
  first. A range's end moves the date on first, then finds that day's start.
- An export needs a bound pen's `start` and `end` to cover its range to the millisecond (the chart
  on screen still allows a second): a binding that read a moment less is waited for, then refused.
- In the Designer neither the chart's `output` nor the Time Range's props are written: the Designer
  saves every prop a component holds with the view, so they changed the view each time it showed.

### Gateway: renamed configurations keep their charts, note moves, export text, Core quality

- A chart table's owner is recorded by the configuration's key (the `uuid` in its `resource.json`,
  which a rename keeps and the gateway page's copy makes new), not by its name: a configuration
  disabled and renamed keeps its table and its private charts, also from another configuration that
  reaches the same database through a second connection. A claim from before keys stays its owner's
  by name and takes the key at its next use (a disabled one's at the gateway's start). A
  configuration written by hand without a key is given one. Two records with one key (a folder
  copied by hand) do not run, and the gateway page says why.
- A note moved to another time is stored there first; the removal of the note at its old time is
  checked again (the user, the rules, the tag and its historian, the configuration, the deadline)
  right before it is written. Refused, or failed, the old note stays, and the answer keeps the new
  note's id and says the move is not complete (`incomplete`).
- An export page also ends by the text of its values (about 8 MiB, a text value by its length), and
  an export holds at most 512 MiB of value text: past it the gateway refuses it, naming the range.
- On the Core historian, a slice with a bad value for a second of an hour is drawn uncertain: its
  share of good (0.99972) was read as rounding. Only a shortfall worth less than 2 ms of the slice
  is rounding (a whole good hour gives 0.99999972).
- Notes are read from a first window of a day (was an hour): a range of a day or less is one read
  per pen.
- A configuration whose settings did not validate no longer offers notes in the chart.

### Gateway: aggregate bars without a slice, notes in windows, tag info deadline, status checks

- Bars made from the historian's aggregates (above the 2,000,000 stored values read one by one)
  leave out a period with a slice the historian gave no row for, and say some periods have no bar,
  instead of showing the total of the slices it did give. A slice still to come is not missed, and
  on the TimescaleDB historian, which leaves out a slice with nothing stored, no row is an empty
  slice.
- Notes are read newest first, per pen, in windows sized to how many notes they hold, a note in two
  windows (a range note, or one on their edge) kept once: a range with a note every minute over a
  year no longer has the historian hand over all its 525,600 notes to show the newest 1,000. A read
  stops once the historians handed over 50,000 notes, and says some were left out.
- Tag info ends by its request's deadline: the permission, info, history and limits reads all wait
  only until then, a limits read cut short keeps nothing in the cache, and nothing is answered
  past it. A tag provider that does not answer is told as a timeout (browse and search too).
- A historian note changed on the chart replaces the note before it on the Core historian too
  (after a reload the note kept its first text there: the change was stored as a second note). A
  change of its text keeps the note and its id; a change of its time or end stores it under a new
  id and removes the one before.
- The gateway page's status no longer shows the result of a database check made before the
  configuration was changed (another database while the check ran): a check's result is kept only
  for the configuration it checked, while that one still runs.

### Browser: export text budget, moved notes, Time Range zone, bound times, small values

- An export counts the text of its values (text pens, bound rows and calculated results) as its
  pages arrive and before the file is built: past 100 MB it stops and says to choose a shorter
  range, instead of running the browser out of memory on long strings. The whole export (the wait
  for bound pens and the hold of `output` while it waits) is one workflow in `exporter.ts`.
- A note moved to another time no longer shows twice until the historian catches up: the new
  note replaces the old one at once. A move the gateway could not complete (the new note stored,
  the old one kept) shows both and says why.
- Notes read for the chart before (another saved chart opened) are no longer drawn on the first
  plot while the new chart's notes are read.
- A change of a Time Range's `timeZone` alone reads its From and To again in the new zone and
  writes `value` with it.
- Numeric times of a bound pen are epoch milliseconds: a time early in 1972 is no longer read as
  seconds (the year 3968). Rows in epoch seconds say so with `"timeUnit": "s"`; `start` and `end`
  are always milliseconds.
- A value below 1 on a pen without a format shows four significant digits (0.000139, 0.00015;
  was 0.0001), and the power-of-ten form drops trailing zeros (1.2e-5).
- `initial.span` reads `M` as a month, as the time picker does (was a minute).

### Upgrade notes

- A bound pen whose rows give epoch seconds needs `"timeUnit": "s"`: numbers are no longer taken
  as seconds when they look small.
- A configuration without limit fields (Maximum Pens, Maximum Range, Maximum Export Points) has no
  limits; empty is the default. With Maximum Pens empty the gateway still allows at most 200 pens,
  and with Maximum Export Points empty an export holds at most 20,000,000 points.
- Maximum Pens takes 1 to 200 (was 1 to 100), so an explicit maximum reaches what an empty one
  allows; its description says "Empty: 200".

### Browser: daily bars where midnight is skipped, export sums, note times, Notes off

- Bars refresh on the gateway's days where the clocks skip midnight (America/Santiago on
  7 September 2025 starts at 01:00): a fixed chart's last refresh of a daily bar no longer stops an
  hour early and leaves that hour out. A repeated midnight starts the day at the earlier one, as on
  the gateway.
- An export of a calculation over two or more inputs (a sum of two tags) is no longer refused at
  500,000 timestamps: its inputs are aligned within the export's own budget of calculated values.
- Editing only the text of a historian note keeps its times to the millisecond (12:34:56.789 was
  saved as 12:34:56.000, and a period within one second was refused). The note dialog shows a time
  off a whole second with its milliseconds, and a typed time takes up to three decimals.
- Notes off hides the chart's own notes and bound annotations too, from the plot, the flags and the
  Pens tab, not only the historians' notes; they come back when Notes is turned on.

### Gateway: reads checked under the levels they go out under, alarms, count bars

- Every read of protected data (history, bars, export pages, notes, alarms, live values) follows
  one rule: a tag's read permissions are read under the session's security levels and paired with
  them, and right before anything goes out they are read again under the levels then, after which
  the configuration and the session are checked. A live batch whose check was read under levels
  the session no longer holds (a role lost while it was pending) is dropped; a bars answer reads its
  pens' tags again once all pens are in, so a permission tightened on one pen while another was
  slow keeps that pen's bars unsent.
- A long range's slice with any good sample is drawn (uncertain when some are bad); only a share
  of good of exactly 0 is a gap. One good reading among thousands no longer became a gap.
- Alarms chattering after a past range no longer push the range's own alarms out of the overlay:
  the journal is read newest first only through the range's end, and the later clears of the
  alarms kept are read after it, earliest first.
- A long range that ends during a held fault starts its gap at the fault also when the
  historian's whole edge slice after it is empty (it started at that slice before).
- Count bars count stored text values too (good and uncertain); sum, average, median, minimum and
  maximum of a text tag are refused with why instead of showing no bars.
- The alarm overlay reads the journal in windows of bounded time, newest first, at most 50,000
  rows over all of them, and looks up a later clear by the alarm's event id (or in bounded windows
  past 16 alarms), the request's deadline checked before each read: a chattering alarm no longer
  has one read load weeks of journal rows.
- An alarm active from before the week the overlay reads, acknowledged in the range and cleared
  after it, is shown (it was dropped: its acknowledgement alone did not count as an activation
  when its clear was looked up).
- Bars of a range with nothing stored on the TimescaleDB historian are empty instead of failing
  with "it gives no sums per period": that historian answers no Count row for such a range.

### Browser: ranges within 1970 to 9999, live values before history, late chartId bindings

- A range stays between 1970 and the year 9999 and at most 100 years long, whatever the
  configuration's maximum range: zooming out, the wheel, panning and the half steps stop there
  (before, with no maximum range, a chart zoomed far out read nothing and then stopped drawing).
- A time no date holds (`now-300000y`) or a day the calendar has not (30 February) is not a time
  in the time picker, a link or a saved chart, instead of an error; a number format shows at most
  20 decimals.
- A live value that came just before a pen's history is drawn with it; it could stay unshown
  until the next read.
- A link to a saved chart with changes on top keeps those changes on a page whose `chartId`
  binding comes after the chart started.
- A fixed range of a Time Range in the hour that comes twice in autumn moves its charts to the
  instants it shows (before, a zoom across that hour could leave them where they were).

### Browser: Back keeps Today so far, exports work out only what they need, refused live pens

- Back and Reset bring back a range kept as an expression with the zone it was worked out in:
  Today so far in Brussels, zoomed and taken back, is Today so far again and stays at midnight as
  the clock moves, instead of a span of hours that moved on with it, and a Time Range synchronised
  with the chart gets Today so far too.
- An export works out only the calculated pens the file needs (the visible ones and what they
  use), not every hidden one, and checks each result's size before it is made: past 20,000,000
  calculated values it is refused with why, instead of running the browser out of memory.
- A pen whose live values the gateway would not subscribe (outside the allowed roots, or a tag the
  session may not read) says live values are off, as its history read says why.

### Gateway: tag read permissions

- A tag's own read permissions in Ignition now apply to a chart: a session whose security levels
  do not meet them gets no history, bars, export, notes, alarms, live values or tag info of the
  tag, and browse and search leave it out. Before, history and bars of such a tag were read
  through the historian, which does not check them. The pen says why, nothing more.
- A tag's settings (unit, format, historian, limits) are read as the gateway, so a user who may
  read a tag gets its info and live values also when it has read permissions.

### Gateway: live values and browse checked again before they go out, Core line slices

- A live value buffered before its tag's read permissions were tightened no longer goes out: the
  tags of each batch are read once more under the session's security levels right before it is
  sent (one read, holding no thread); a pen they may no longer read stops and says why. A check
  that does not answer within 5 seconds drops its values, and the chart subscribes again and
  reads its range.
- Browse and search read the permissions of the folders and tags they found once more after
  reading their settings, so a tag whose permissions were tightened meanwhile is left out, with
  its name and description.
- A live subscription waits for its tags' read permissions without holding one of the gateway's
  request threads, so a slow tag provider no longer holds up other charts' init, history and bars;
  the configuration and the session's levels are asked again before it subscribes.
- On the Core historian a line's aggregated slices are read on the historian's own grid (whole
  hours from 00:00 UTC for hourly slices), so a spike is drawn in the slice of its own time, and
  one in the last part of the range is no longer left out. On the TimescaleDB historian a line's
  slices of 5 minutes or more are whole rollups.
- A configuration whose settings do not validate (a browse root edited by hand into no tag path)
  is refused on every request with why, instead of failing with a reference to the gateway log.
- A chart user is no longer told another configuration's name or a chart table's name: such a
  problem says that the gateway page (Services > PowerChart Ultra) says why.
- The alarm overlay keeps the newest periods also when the journal holds more than 50,000
  matching rows: a read cut there is read again over its later part.
- On Oracle, a user of an identity provider without a name sees their stars (Oracle stores an
  empty name as NULL).

### Gateway: chart table ownership, request deadlines, alarm overlay

- A configuration whose settings cannot be read keeps the chart table it owns also when another
  configuration has its name but for case: a third configuration on that table no longer takes it
  (with it the private charts, under its own admin role). Which configurations run, the names
  shared but for case and who owns which table are decided from one snapshot of every record.
- A chart table claim whose write fails (the database's failure) no longer switches saving off
  until a configuration changes: the store stays, the gateway page shows the problem, and the claim
  is tried again at the next use. Only a table another configuration keeps switches saving off.
- A history, bars, export page, notes or alarms request ends at the deadline stamped when it
  arrived: its wait for the session's queue no longer adds to the 120 seconds it has.
- An alarm overlay with more than 2,000 periods keeps the newest, as notes do, not the oldest: the
  end of the range (now, on a live chart) is never the part cut off.

### Browser: Show as on bound pens, year and month offsets, Designer descriptions

- Line and Step line in a pen's Show as now override a bound pen's own style (the README's Batch
  yield, bound as bars): they are kept with the chart and in links as the style `line`, where
  before they cleared the choice and the pen went back to its binding's bars. A bound pen with no
  style set still draws as its binding asks.
- A relative offset in years or months works out the year and month first and then keeps the day
  within that month: `now-1y` on 29 February 2024 is 28 February 2023 (was 29 March 2023), and
  `now-1M` on 31 March is the last day of February.
- The props' descriptions the Designer shows match the component: the gateway page is under
  Services > PowerChart Ultra, the clean display's legend sits under the plot and holds no values,
  and every field of the view's pens, bound pens, annotations, panel and output is described.
- The sample's Trends page has the README's Batch yield as a bound pen (bars per finished batch).
- README: the Development section's addresses are those of the local dev stack.

### Browser: bars past a fixed range's end, a Time Range in another zone, notes on hidden pens

- A fixed range whose end falls inside a bar's period (12:30 with hourly bars) reads that bar
  again every 30 seconds until the period ends (13:00), and once more when its end has settled,
  so it shows the period's final value; the chart's lines still follow the range's own end.
- A Time Range that reflects an expression from a chart in another zone (Today so far from a
  Brussels chart on a picker in UTC) keeps working it out in that zone as it moves on, and writes
  that zone in its value, so a query bound to it reads the same hours as the chart.
- A new note on a chart whose tag pens are all hidden goes on the pen its dialog shows (the first
  tag pen) and into its historian, instead of being kept with the chart while the dialog showed a pen.
- An address write the browser refuses (too many in a short time, an address too long) leaves
  the address as it is; the chart opens or changes as asked.
- README: a bound pen without `visible` is on the chart when it opens.

### Browser: final bars after a slow read, Back on a page with two charts, paths with spaces

- The final read of a fixed range's bars, once its end has settled, is no longer swallowed by a
  slow bar read that started before then and was still on its way: it is owed until a read starts
  after it was asked, so the last bar shows its final value.
- On a page with two charts, browser Back past a pasted link that opened a saved chart in the
  second chart (the one that does not own the path) takes that chart back to what the address now
  asks for: its own `chartId`, access checked, or the view's chart.
- A tag path with stray spaces (`[default] Plant/Flow `) in the view's pens, a link or a saved
  chart is held as the gateway reads it (trimmed, as each part), so the pen gets its name, unit,
  format, limits and notes.
- A live chart whose history read was refused (busy, no configuration, a range not allowed) waits
  10 seconds before it reads again, then longer up to a minute, instead of reading on every tick.
- The history loader's state updates have no effects of their own (React may call them twice):
  a live batch that came before its pen's history is no longer held twice.

### Browser: limits on open, links without pens, zones in a sync group, state colours, large CSV files

- A saved chart, Revert, a link and the view's own chart open within the configuration's limits
  now: its pen limit and its maximum range (a saved week after the maximum went down to a day
  opens on its last day, and a live range keeps the shorter span as the clock moves on). A notice
  says what was cut; the saved chart itself is kept as saved, and Revert no longer overwrites it.
- An unsaved chart without pens keeps its range, chart notes and settings in the address and in
  a copied link (one rule for both); a page left as the view opened it keeps a clean address, also
  when the view's own range is fixed (its empty chart is the one of the time the page opened, not
  worked out again at each write).
- The charts of a sync group show the same range whatever their own zones: an expression such as
  Today so far, shared by a chart bound to a Time Range in Brussels, moves on in Brussels on a
  chart in UTC too, and its range button there says Today so far.
- State colours are taken layer by layer, the binding's, then the chart's, then the
  configuration's, each by the state's value or label: a configuration's `Cleaning` no longer wins
  over the chart's `cleaning`, nor one keyed by 2 over the chart's keyed by the label of 2.
- Browser Back or Forward to a new chart's address opens its state as a link does: within the
  configuration's limits now (after a switch to one with fewer pens or a shorter range), with the
  notice of what was cut. One path in the chart puts a state from the address on screen: at the
  start, a pasted link, and browser history.
- After a switch of configuration the chart on screen is no longer read back from the address as a
  link (its notice said "This link has ..."), and the address follows the chart as cut to the new
  limits, so browser Back still finds the earlier chart there.
- A copied link from a chart that does not own the page's path (a second editable chart with its
  own `urlKey` on `/trends/A`) keeps the page's path and carries its saved chart in its own entry;
  the recipient's chart opens that one, with its access checked. Before, its link put its saved
  chart in the path, so the page's main chart opened it too. The sample project has `/pair` for it.
- A chart note's id from a link or a saved state is kept only when it has a chart note's own form
  and no other note has it; any other gets a new one. A crafted id such as `h:x` no longer shows a
  chart note as one from the historian, and two notes with one id are no longer removed together.
- A CSV export is built in parts of 50,000 rows: a file within the export's budgets (up to
  20,000,000 points) no longer fails for being longer than a browser allows one string to be.

### Gateway: chart tables kept by their owner, configuration names, medians, tag info

- A chart table passes from the configuration recorded in it to another only once that one has
  verifiably left it: it was deleted or renamed, it saves no charts, it names another table prefix,
  or its own connection shows a claim of its own with another id. Two connection names reaching
  one database with the same prefix no longer let the second take the first one's charts (its admin
  could list and open private charts). Every claim gets an id; one from before gets its id at its
  owner's next use. A table conflict on Open says why instead of a storage failure.
- Configuration names that differ only in case are refused on create, change, copy and rename
  (a chart finds its configuration whatever the case, so a view naming `Plant` could get the
  broader rules of `plant`). Two such configurations already stored do not run: both are kept,
  shown as faulted with why on the gateway page, and a chart naming either says so.
- A median is made up to 2,000,000 stored values whatever the historian's Count said first: every
  row read counts against that limit, and its memory is taken from the gateway's budget for medians
  as the rows come. A historian whose Count leaves values out (the TimescaleDB historian's,
  Good_Unspecified) no longer makes a one-hour median fail far below the limit.
- Tag info answers every tag under its path as the chart asked it, a refused one too: a pen whose
  path carries a stray space (`[default]Plant/Flow ` from a link or the view's chart) gets its
  name, unit, format and limits instead of being asked for again and again.

### Gateway: saves at the revision read, honest aggregates, bounded bar answers

- A save names the revision the chart was read at (`charts.update` without one is refused), and
  revision 0, a chart stored before revisions were kept, is compared like any other: a second tab
  saving its old copy of such a chart after the first saved is refused as a conflict instead of
  overwriting it.
- What a historian's Count, a zero count and its average mean lives in one place
  (`HistorianType`). The Core historian's Count counts every sample, bad ones too; the TimescaleDB
  historian's leaves out bad samples and Good codes below 192 while its Sum and Average take every
  number (measured on 8.3.6). On a zoomed-out line, a slice such a Count gives as 0 beside a mean is
  no longer dropped as empty: its stored values are read to tell (up to 200,000 per pen), so a slice
  of good values shows, one of only bad values is a gap (not its bad numbers), and one that could
  not be told is drawn uncertain.
- Bars above the raw budget on the TimescaleDB historian no longer divide a Sum of every value by
  a Count of some (two readings of 10, one counted, gave an average of 20): an average is the
  historian's own average of a period read as one slice, and a period of several slices has none.
  A zero count beside a sum leaves its period out (`incomplete`) instead of a partial total.
- The raw bar budget is kept by the rows a read actually gets, whatever their quality: a read that
  gets more than 2,000,000 (a Count that left values out) keeps none, drains quietly, and the bars
  come from the aggregates.
- A failed aggregate read for bars is answered as the failure it is, with a reference to the
  gateway log, not as "it gives no sums per period, pick a shorter range".
- One bars answer holds at most 200,000 bars over all its pens (40 pens of 5,000 bars): a pen past
  that is refused with why and not read, so 200 bar pens no longer build a million bars, and a
  second copy of them, in one reply.
- A renamed configuration keeps its chart table when its old name goes to a new configuration on
  another table before it runs again (disabled, renamed, the old name reused): a recorded owner
  keeps a table only while a configuration of that name still names it. Two configurations that
  swap names no longer lock each other out either.
- A configuration whose `config.json` cannot be read (a hand-edited limit that is no whole number)
  is shown as faulted with why on the gateway page and logged as a warning, no longer left out with
  a debug line.
- Tag Browser Roots says what empty means: every tag provider but `[System]`.
- `init` no longer sends `restrictedRoots`, which nothing read.

### Gateway: historians read as the tags say now, bars read value by value on every historian

- History, bars, exports and notes ask the platform for a tag's history through its tag provider
  (`prov:default:/tag:Plant/Flow`). The path made from `[default]Plant/Flow` before put the
  provider in a historian's place: with a historian of the tag provider's name, 8.3.6 read that
  historian, another tag's history maybe. A tag provider named with a ":" is refused as no path.
- Tag info decides on a tag's limits by its historian read from the tag now, before the limits are
  read and again right before the answer, never from the minute's cache: a tag moved to a historian
  the chart may not read gets no limits read or sent. Browse and search show a tag only by its
  historian as the tag says now, and the info they send carries it.
- A tag whose history settings cannot be read (no `historyEnabled`, or one at bad quality; history
  on without a readable `historyProvider`) no longer counts as storing no history: while the
  configuration names allowed historians, tag info refuses it with why and sends no limits, and
  browse and search leave it out.
- Bars trust no historian's own count or share of good any more: on every historian, the
  TimescaleDB historian too, they are read value by value within the pen's budget of 2,000,000
  stored values, bad ones left out. The TimescaleDB historian counts a sample as good only from
  quality code 192, so an hour of values stored as Good_Unspecified (code 0, good in 8.3.6)
  counted 0 and had no bar. Above the budget the bars are the historian's aggregates, said to maybe
  hold bad values, a period lacking one left out; on the TimescaleDB historian they are read in
  slices its UTC rollups fit (a chart in Asia/Kolkata reads hourly bars in half hours, a day's bars
  in 45 minutes), never an hour cut in two.
- Bars above the budget on the Core historian hold their own period's values again. For an
  analog tag the Core historian takes its Sum, Minimum and Maximum per slice in windows on whole
  multiples of the slice's length since 1970 (UTC), whatever the read's start, while its Count
  follows the read's slices: a day of bars in Brussels (from 23:00 UTC) was summed over the hour to
  the next UTC midnight and then over UTC days, so the first day showed one hour of values against a
  day's count and the day still open a whole day against its hours so far. On every historian but
  the TimescaleDB historian the aggregates are now read in slices on that grid that fit every
  period (a day in Brussels in hours, in Kolkata in half hours).
- The TimescaleDB historian's share of good is read as the percentage it is (0 to 100), also for
  lines: a slice with one good sample in a hundred (1.0) was taken as wholly good.
- The tag reads made within a history, bars, export page or notes read (the tag's historian, data
  type and store rate) wait until the request's deadline at most, not 30 s each: a slow tag provider
  no longer keeps a query thread after its request has answered. One not done by then is answered
  as timed out.
- An export page is charged against the limit in force after it was read (a limit lowered meanwhile
  counts), and says that limit: the browser checks the file's own size by it.
- A search that cuts a folder at its limit says it is not complete; when it found nothing, the side
  panel says no tag matched in the part searched, not that none matches.
- A saved chart's pen of any kind but bound and calculated has its path checked, as the browser
  opens it as a tag pen.

### Browser: links, Delete, bar refreshes and the phone readout

- A copied link holds only its own chart's state (its `urlKey`), never another chart's on the
  same page or anything else in the page's fragment. A link carries the chart as shown (its pens,
  range and chart notes), so sharing a link shares that; the README says so.
- The Delete dialog takes the chart's id, title and revision when it opens and deletes only that
  revision. Opened while a Save was on its way, it closes once that Save comes back with a new
  revision (or another chart is on screen), so newer work is never deleted unasked.
- A refresh of bars still growing replaces every kept bar that ends after where it reads from:
  with hourly and 90-minute bars on one chart, the hourly bar of 10:00 no longer showed twice after
  a refresh from 10:30, and a period that now has no value loses its old bar. The same for
  comparison bars.
- A chart whose `chartId` is cleared while the saved chart it named is still on its way no
  longer opens that chart when the answer comes.
- On a phone, a new trace opens its readout at the first reading also when the tap comes while
  the readout still glides to a cue: the readout's own glide stops, where the browser's smooth
  scroll went on a few pixels after the reset.
- The legend's model (its pens, a step lane's header, its head's comparisons and the readout's
  rows) is made in `chart/legend.ts`, outside the React component, with its own tests.

### Browser: pen limit, Time Range write-back, final reads and notes

- The alarm list names the pen of an alarm's whole tag path (in any case): an alarm on
  `Tank/Level_SP` is no longer listed under a `Tank/Level` pen, nor one under another provider.
- A link, a saved chart or the view's `initial` chart with more pens than the configuration's
  Maximum Pens opens with its first pens and a notice that says how many it had, instead of every
  read being refused. So does the chart on screen after a switch to a configuration with fewer.
- A fixed range whose end has passed is read once more a minute after its end (store and forward
  may still bring values), history and bars: a day's last read that started at 23:59:40 no longer
  leaves its last values and its last bar out.
- A Time Range's `value` carries its id (`source`), and a chart writes a zoom or pan back only to
  the Time Range its value names: a chart with its own `now-8h` to `now` range no longer moves the
  page's picker that shows the same range. A binding that copies only From and To writes back to none.
- A note saved or deleted just before a switch of configuration or chart is not laid over the
  notes read afterwards when its answer comes late, and only the note dialog that asked closes or
  says why.
- The Pens tab counts a pen's values in the range, not the gap points where its line breaks (a
  bound pen with `gapAfter`). Its rows and the notes list are made in `chart/penRows.ts`.

### Gateway: writes checked where they write, bounded notes and bars

- A note write takes its place on the query threads first, by the historian its tag was allowed
  on, and only then checks the user, their permissions, the rules and the request's deadline, right
  before it writes: a note role taken away or a historian no longer allowed while the write waited
  for its place (a slow tag read, a historian that holds its reads) writes nothing, and a write
  whose request has answered never starts.
- A star is stored only while its chart is still the revision it was allowed on and not deleted
  (the insert is made from the chart row itself); a chart made private while the star waited is
  read again and the star refused, so it no longer counts once the chart is shared again.
- A delete names the revision the confirmation was about: when someone saved the chart after the
  dialog opened, the delete is refused as a conflict and says so.
- A notes read keeps only the newest 1,000 notes over every tag while it reads (it says when some
  were left out) and starts no tag's read once its deadline has passed.
- Bars on a historian that does not say per sample whether a slice holds a bad value (the Core
  historian) count the stored values first. Up to 2,000,000 they are read one by one as before;
  above that, or on a historian that cannot count them, the bars are the historian's own sums,
  counts, minimums and maximums per period, and the pen's legend tooltip and the bar's x-trace say
  "These bars may include bad-quality values". Before, such bars read every stored value of the
  range, without a bound.
- One budget of 2,000,000 values read one by one per bar pen covers every raw read it makes: on
  the TimescaleDB historian the slices with bad samples are counted (their count over their share
  of good) before they are read raw, so one long stretch of them no longer reads millions of values
  unbounded. Above the budget, or when those values cannot be counted, the bars are the historian's
  own aggregates, said as above.
- A period with a slice the historian gives no usable sum, count, minimum or maximum for (the bar's
  value needs it) has no bar, rather than the total of the rest of it: a daily sum no longer leaves
  out an hour without saying so. The pen's legend tooltip says "Some periods have no bar" and why.
- A change of a note keeps the note's own type when a script stored it with one (say "batch");
  before, a text correction stored it as a plain note.
- A tag search that could not browse a folder says it is not complete.
- A chart whose configuration prop is not text says "The chart's configuration prop must be
  text." when it starts, not a configuration named with a placeholder.
- An export page that failed after its read (the value before the range, the final check) counts
  nothing and is read again whole, that value included; a second page of the same pen while one is
  read is refused as busy instead of waiting on a query thread.
- A historian's type (which decides how bars are read) is parsed once and kept while its settings
  stay the same, instead of for every bar pen.

### Gateway: notes on their own tag, reads pinned to their historian, chart writes checked at the write

- A note is changed or removed only on the tag it is on: the gateway first reads the note of that
  id from the tag's historian at the note's own time (a change sends it as `noteTime`), so a note
  id sent with another tag changes nothing (the TimescaleDB historian removes a note by its id
  alone). The tag's historian is read again and the user and rules checked right before the write.
- History, bars, export pages and notes stay with the historian their tag was allowed on: when the
  tag's historian changes while a read runs, what was read is not shown and the chart says to read
  it again. Before, the final check used the historian looked up after the read.
- A chart list answer reads the stars and counts first and the charts last, in one read, so a chart
  made private while the list is read no longer shows in Favourites and not in Charts. Opening a
  chart reads its star before the chart itself.
- A save, rename, share, delete or star is allowed again right before its statement, on the
  connection it writes with: an admin role removed while the chart is looked up writes nothing. An
  update or delete writes only the revision it checked (a delete of a chart changed meanwhile is
  refused). A queued request whose deadline passed before a thread took it up is dropped, and no
  saved chart is written after a request's deadline, so a retry after a timeout never makes a
  second chart.
- Bars are made from the stored values, bad ones left out (within the pen's budget, see above).
  The Core historian weighs its share of good by time, so a bad sample held for a millisecond went
  into a bar's sum before.

### Browser: bars refreshed by their open periods, a configuration switch while starting, zones

- While the newest bar still grows (live, or a range ending later than now), the 30-second refresh
  reads only the periods still open (and one that ended less than a minute before the last read)
  and adds them to the finished bars, instead of reading the whole range again. Yesterday's bars
  beside Today are read once.
- A change of the chart's configuration while it starts, or after it could not start, starts it
  again under the new one; the answer for the old one is not used.
- A Time Range writes its time zone with its `value`, and a chart bound to it works From and To out
  in that zone: a Brussels picker on "Today so far" and a chart in UTC read the same hours.
- A change of the chart's `timeZone` reads bars and history again; before, bar pens stayed empty
  until the chart changed.
- A comparison's history is drawn only for the shift it was read for: panning across a change of
  daylight saving time no longer shows the old curve an hour off until the new one comes.
- An older Charts list answer (or failure) no longer replaces a newer one, and a star click waiting
  behind another is not sent once the chart has switched configuration.

### Browser: a switch of configuration, the pen limit and saving twice

- A chart whose configuration changes (a binding on its configuration prop) reads everything again
  under the new one: tag info and limits, history, bars and the range they cover, comparisons,
  alarms, notes and the roles to share with. Answers still on their way for the old one are
  dropped. Before, a fixed range kept the bars read under a configuration that allowed the tag.
  A configuration set by a binding is now read as its value on the gateway too.
- A switch of configuration also clears the saved chart on screen (its title and saved state):
  the chart stays as an unsaved one, and a saved chart the view asks for (its `chartId`, or the
  page's path) opens again with its access checked under the new configuration. The Charts list,
  favourites and star marks are read again, and a list or star answer asked under the old
  configuration is no longer shown. The tag tree and search in the side panel start again under
  the new configuration's roots.
- A chart bound to a Time Range stops writing its time back to it once its range binding no longer
  comes from that Time Range (another Time Range, a fixed range, a start and end).
- The pen limit is the gateway's: with Maximum Pens empty a chart takes at most 200 pens, also
  from the tag browser, the initial pens and bound pens that join later.
- A second click on Save while the first save is on its way is not sent again (it was refused as
  someone else's change).
- A clean tile without its legend (`legend: false`) still says why its saved chart is not there:
  deleted, no access or not found.
- The share dialog asks the gateway for the roles to share with when it opens
  (`charts.shareRoles`).
- A link or saved state with numbers too large for JSON (1e999) keeps no axis scale or note end
  of them, and a bar period the gateway refuses (48 hours, 1000 days) is not kept.

### Gateway: history that never holds up the rest, bars from good values, safe configuration writes

- History, bars and export pages no longer hold a request thread while a historian reads: init,
  browse, open, save, star and live subscribe never wait behind a slow historian, in any session.
  Saved charts, browse, search and tag info run on threads of their own (at most 3 per session),
  so a chart database that hangs or a slow tag provider never holds up init, history, bars, live or
  an export either, and every statement on the chart database gives up after 30 s.
  A session runs at most 3 history reads at once on the shared query threads, so one dashboard of
  many charts cannot take them all. A request ends at its deadline (120 s): the pens still out come
  back as timed out, each on its own, and no read starts after it. One historian read waits at most
  90 s and the browser 150 s, so the chart says which pen did not answer.
- Tag info a search read once is dropped from the chart's caches as soon as it expires, rather
  than kept until a cache reaches its size.
- The gateway page's status, Test Connection and a configuration's Save count the saved charts in
  the database (`COUNT(*)`) instead of reading every chart.
- With no tag browser roots, `[System]` (the gateway's own tags) is no longer readable by a typed
  path or link either: it was hidden in the tag tree but its history and live values could be read.
  Name a root under `[System]` to trend those tags.
- A refusal of the module's own (a range too long, too many pens, a period not offered) goes to
  the chart as it is written; the text of an argument error from the platform is kept in the
  gateway log under a reference and the chart gets a plain message with that reference.
- Starting an export runs on the session's own work threads with one deadline, and reads its pens'
  historians from the tags in one read instead of one tag after another: exports of many pens
  against a slow tag provider no longer hold up init and live of other charts.
- The roles to share with are no longer read from the user source in the chart's start (`init`):
  the share dialog asks for them (`charts.shareRoles`, answered `{roles, problem?}`) on the
  session's work threads, so a slow user source never delays a chart's start.
- A history read that a historian never ends gives its session's place on the query threads back
  at its request's deadline (the thread it holds is still counted and made up for with a spare
  one), so a dashboard whose historian hung reads from its healthy historians again. Notes and
  alarms reads count towards a stuck historian or alarm journal as history reads do.
- What a read sends is checked against the configuration in force when it ends, export pages
  included: a browse root removed, a historian no longer allowed or the configuration disabled
  while it ran keeps the data from going out.
- No request keeps what it was allowed across a wait. Right before an answer that carries
  protected data goes out, and right before every write, the gateway resolves again which
  configuration the chart uses, that configuration as it is then and who the session's user is
  then, and checks the answer's own object against it: each history pen and each pen of a bars
  answer (its tag, the historian its data came from and the whole periods read), export pages,
  notes and alarms (from the alarm journal named then), saved charts and the chart list (a chart
  the user may no longer read goes out by its status only), browse, search and tag info. A note,
  a saved chart or a star is written under the user's permissions at that moment: an admin role,
  a note role, a browse root or an allowed historian changed while a request waited applies to it.
- Bars: a bar's sum, average, count, minimum and maximum are made from good and uncertain values
  only. The historians' own aggregates count bad samples too (the Core historian sums and counts
  them, the TimescaleDB historian sums them), so slices with bad samples are read raw.
- Bars: medians being worked out keep at most 4,000,000 values in memory together over the whole
  gateway (two of the largest a read may hold); one that finds no room is refused as busy, with
  why, and each keeps no more than the room it took.
- Bars: a slice whose count the historian cannot give (no count, or one marked bad) is read raw
  instead of being taken as empty, so a bar never leaves out stored values silently. A slice is
  empty only when its count is 0 or, as the Core historian answers, missing with `Bad_NotFound`.
- Bars: where the periods fall is one fixed rule, so a pan never changes what a finished bar holds.
  Minutes and hours start again at every midnight (a day the clocks change has 23 or 25 hourly
  bars, and a period that does not divide the day ends short at midnight); days, weeks and months
  are counted on the calendar from 1970 (every 3 months falls on January, April, July and October).
  A bar of minutes or hours is at most a day; the pen editor and the gateway say so.
- Bars: a period whose whole edge periods would read more than the configuration's longest range
  (a bar of a month on a seven-day configuration) is refused with why, and a long bar (a month) is
  read from hourly slices instead of every stored value.
- Bars: the historian's slices always fit every period exactly. A period that does not divide the
  day (50-minute bars, whose last bar of the day is 40 minutes) was read in hourly slices, which put
  part of one bar's values in the bar before it; the slice is now the widest that fits every period
  (here ten minutes), and with none that keeps the read to 200,000 slices the stored values are read.
- A read under way when the component's configuration prop switches to another configuration
  (a binding moving a chart from a broad configuration to a restricted one) sends nothing, and
  exports started under the old one stop. Every answer is checked as it goes out (browse, search,
  tag info and saved charts too, and each pen of a bars answer as it is put together), and a
  saved-chart write just before it writes.
- A historian that stops answering can no longer take every query thread: the platform's history
  API has no timeout or cancel, so a read still running past its request's deadline is made up for
  with a spare thread, and a historian with 2 such reads has its new reads answered "busy" with why
  until one ends. The gateway log says so once.
- Bars are numbered per stream like history: a pan or a new range gives the bars request before it
  up on the gateway, and its reads still waiting leave the queue.
- Bars of minima or maxima no longer take a historian's minimum or maximum marked bad (a false
  zero) or missing (an endless bar): such a slice is read raw.
- An export of many points at one timestamp (batch records) keeps at most a page of them per page,
  and every row the historian reads again counts towards the export's work.
- On a historian that cannot count, the value before a range is searched for from the newest end
  instead of reading up to a year of raw values.
- A live cleanup of an earlier load of the chart that arrives late no longer stops the new load's
  live values, and a live batch that fails no longer ends live values for the chart.
- A database's or historian's own error text no longer reaches the browser: the chart says what
  failed with a short reference, and the gateway log has the details under it.
- Notes, alarms and export pages are read on the session's read queue like history (note writes
  too), each
  answered at the latest at its deadline (120 s), so a slow historian or alarm journal no longer
  takes the request threads every chart shares. A session keeps at most 1,000 reads waiting and
  the gateway 10,000 ("busy" past that); a history request replaced by a newer one, or past its
  deadline, takes its waiting reads out of the queue unread.
- A tag search ends after 30 s with what it found ("timedOut"), and a newer search of the chart
  stops the one before.
- History requests are numbered per load of the component instead of by the browser clock: a
  clock that steps back no longer makes every read of a page "stale".
- A star that was stored is reported as stored when its count cannot be read afterwards (the
  count is left out).
- Sharing with roles: where the identity provider is not named like its user source, the roles
  come from the user source it names; an identity provider without one says so in the dialog
  instead of offering no roles. Charts belong to the identity provider's name plus the user
  name, as before; the docs now say so.
- Cached tag info expires and is capped per chart.
- Discrete pens read through the bucket fallback no longer show a long gap where a state was
  stored every second but did not change: gaps are found from every stored value first.
- A saved chart is never reported as not saved because its star could not be read afterwards.
- The tag tree says "First 2,000 shown: search to find the others." under a folder with more
  children, which shows its first ones by name.
- An export of a long range counts pages near its cursor instead of the whole rest of the range for
  every page.
- Moving a configuration's old description and clearing Switch Chart Storage write onto the latest
  revision only: an edit saved at that moment is never overwritten with older settings.
- A configuration's tables are checked in the background, so an unreachable database never holds
  up the gateway's configuration changes.

### Exports, live and overlays that hold up on large charts

- Export: the limit counts the points of the file. Hidden inputs of a calculated pen no longer
  count towards it (a sum of two hidden tags of 800 points each fits a 1,000-point limit); no one
  tag may give more points than the limit, and an export reads at most 20,000,000 points in all.
  Each refusal says which limit it hit, and the reads stop as soon as one is hit instead of reading
  everything first.
- Bars on a slow historian: the 30-second refresh no longer starts a new read while one is on its
  way and throws its answer away, so bars that take longer than 30 seconds to read now show. Only a
  read whose pens, setting, comparison or range changed is given up.
- Comparison bars are drawn only for the shift they were read with (a preset's shift changes across
  daylight saving time), and a pen whose earlier bars could not be read is named beside the
  comparison in the legend instead of disappearing.
- Live: a slice of live values folded into one point keeps running statistics instead of every
  sample behind it, and a live pen keeps at most 120,000 points (discrete pens and bad readings are
  never folded), reading the history again for the time it dropped.
- Notes near the configuration's longest range no longer lose the newest part of the chart: the
  margins around the range shrink instead, and "Notes: more not shown" says when the historians
  had more notes than the chart shows.
- History requests are numbered per page load instead of by the browser's clock: a clock that
  stepped back no longer makes every read look stale on the gateway.
- A saved chart whose link could not be opened because the gateway was busy, timed out or not
  connected keeps its link: a reload opens it again. Only "no access", "removed" or "not found"
  clear it.
- A star clicked just before a reload is sent again only for the same user of the same identity
  source.

### Browser: bound pen exports, fewer bar reads and quiet dashboard tiles

- Export: a bound pen with `gapAfter` exports its rows as bound. The gap points the chart draws
  between rows further apart are no longer written as bad samples, nor counted towards the export
  limit; a row the binding itself marks bad is still written, with its quality.
- Bars: a pen drawn as bars per period reads only its bars. Its history and each comparison's
  earlier history are no longer read beside them (a calculation over the pen uses its bars, as
  before), and a hidden bar pen is read only when a visible calculation uses it. Each bar read
  names its stream (`bars`, `compare0bars` ...), the load of the component and its number, so the
  gateway gives up a bar read that a newer one of the same stream replaced, as it does for history.
- A clean display (`display: "clean"`) no longer reads the list of saved charts: a dashboard of 20
  tiles made 20 list reads at page load for a list none of them shows. A tile still opens its own
  saved chart and checks it is still there when the window comes back. A full chart reads the list
  once at start in every case (before, only when it opened a saved chart).

### Live values that are never lost, comparison bars and a tile that opens its own chart

- Live values are no longer dropped when the live subscription changes: a pen added, or a zoom
  that changes how often values come, lost what the gateway had buffered (a short pulse of a
  Boolean during a wheel zoom never reached the chart). Values of a pen that stays subscribed
  always arrive.
- A live chart reads its range again when live values may have been lost: the gateway numbers
  its live messages and sends one at least every 5 seconds, and a skipped number or 20 seconds
  of silence (a network drop, a laptop asleep) makes the chart read the history once, instead
  of drawing a straight line across the hole.
- Comparisons of bars per period: the earlier period's bars, with the same period and value,
  drawn as outlines over the pen's own bars. The x-trace says the earlier bar, with its own
  period in the tooltip, never an earlier single value beside a bar.
- A chart bound to a Time Range longer than its configuration allows (now-30d on a 7-day
  configuration) shows its last 7 days and passes the whole range on to its sync group; it
  used to ignore the change.
- A dashboard tile on a saved chart's page opens the chart its own `chartId` names: only the
  page's chart reads the saved chart from the address and changes it.
- The export point limit counts every pen in the file, bound and calculated pens too, and an
  export whose table would be too large for the browser is refused before it is built.
- A refreshed alarm setpoint reaches the limit line and shading of a chart that gets no other
  change, and a calculation over a bar pen follows its bars as they load.
- The gateway settings table in the README is in one piece again.

### Gaps, a steady dashboard start, whole legend names and quiet history reads

- Gaps: a time with nothing stored (the gateway was down for two days, say) is a break in the
  line, the band, the markers and a step lane, no longer a straight line from the last value
  before to the first after. The tag's own history settings say how often it stores, for every
  historian: Max Time Between Samples, or sample mode Periodic with a historical deadband of 0
  (which stores an unchanged value too). A gap is more than twice that, at least 10 seconds more;
  aggregated reads break where empty slices are surely longer, and a read whose last stored value
  is long before its end ends on a gap. The x-trace says "nothing stored since ..." there, and a
  range with nothing stored says "No data in this range". Flat data of a tag that stores on
  change (or with a deadband) is a value holding, as before, and live values are never split by
  their spacing. Bound pens can say it with `gapAfter` (ms, or `"15m"`, `"8h"`).
- A chart opened from a menu (a dashboard's tiles) no longer shows "No data in this range." for
  a moment before its data: it says so only once the read for the range on screen has answered
  with nothing, not in the frames between the chart starting, or its range changing, and that
  read.
- Legend in a narrow chart (about 140 px beside a sidebar on a phone): a label is shortened by
  whole folders only (each run a `…`), also the tag's folder when it must, and the tag name is
  never cut ("…erature" is gone). A name that still does not fit takes more lines, its unit after
  it, broken after a `/` ("Line1/" over "Temperature °C"); the legend's rows grow to show every
  line. Also in the phone readout and a tile's pen list.
- No more "Error executing historical tag read" in the gateway log when a range changes or a page
  closes during a read. A history read is never stopped from its writer: one with more points than
  wanted, or one given up (a newer range, the chart shut down, an export dropped), is read through
  and its rows left out, so memory stays bounded; a read not started yet is skipped, and a pen's
  next read is not started. The cases that stopped reads: a text tag's count, which the Core
  historian gives as text ("4"), and an empty slice's (no value, Bad_NotFound) read as "cannot
  count"; the search for the last value before a range; export pages of a historian that cannot
  count (now pages of a time span that held about a page); and bars whose historian gave no sum. The
  module's shutdown gives running reads a few seconds before it interrupts them.

### Phone comparisons, toasts and smaller fixes (UX review, round 4)

- On a phone a pinned trace's readout has a row under each pen for every earlier period it is
  compared with, in its dash: the time its value is from ("Fri 27 Nov 13:27") and the value, as
  the desktop's x-trace box says them.
- The legend's "+N" for comparisons that do not fit is a button: it lists every comparison with
  its dash and start (a sheet at the bottom on a phone), and a tap brings one forward, as its key
  in the legend does.
- Toasts appear at the top of the plots, clear of the time axis, the trace's time and the legend.
- A saved chart learned to be gone (deleted or no longer shared) reads the Charts list again, so
  it no longer lists that chart until Refresh.
- A bar's period that ends at the next midnight says "Fri 27 Nov 23:00 to 00:00", and its x-trace
  box is wide enough for the whole aggregation and period.
- A fixed range in a narrow range button (a phone) goes on two lines, its start and "to" its end,
  rather than cutting the end off.
- Quick ranges that are off say why under them ("Maximum range here is 7 days: Last 30 days is
  off."), as a touch screen has no tooltip for the warning sign.
- Gateway page: the edit drawer's storage warning says "Its 1 saved chart stays", and a refused
  storage switch is one line that points at it ("Not saved: 2 saved charts would stop showing.
  Tick Switch Chart Storage to switch (see the warning above).") instead of the whole warning
  again over it.
- Sample project: the demo's analog tags store a value a minute, the rate of their backfilled
  history, so a running bar's sum of stored values is no longer about ten times the finished ones.

### Readout, sync, editors, favourites and comparisons (UX review, round 3)

- On a phone a pinned trace's readout gives every value whole (a bar's "6,759.5", not "6,75…");
  a bar's aggregation, period and whether the period reaches beyond the view are on a second line
  under it, as a touch screen has no tooltip. A new trace opens its readout at the first reading,
  and readings scrolled out above have a cue ("3 more readings ↑") as those below do.
- Synchronised charts: the first pan after a page loads no longer leaves "Last 8 hours" on every
  range button. A pan kept the range's relative expression (`now-8h`) with Live off, and shared it
  with the group and its Time Range; it now drops it, as a zoom does, and every range label is
  built from the range shown and its Live flag.
- From 600 to 900 px an editor opens under the chart, as the side panel does there: the chart
  keeps its width, plots and every axis above it (over the chart it hid the edited pen's axis).
- One short form for a time in every x-trace box and the phone readout ("Fri 27 Nov 21:00"): a
  bar's period, a comparison's time and "held from"; the trace's header keeps the full form.
- A calculated pen's settings show its expression ("= Line1/Flow / 60") where a tag pen's show
  its path.
- Toasts sit above the legend. The phone's tag sheet says "Tap a tag", without the drag hint.
  Under 760 px Note and Export show their icons, so the chart's title has room.
- Charts tab: a long title is cut in its middle, so "... Reactor A" and "... Reactor B" stay apart.
  A star whose chart was deleted says when it was deleted and when it was starred, and **Clear
  removed (N)** takes the stars of deleted charts off at once (a star without access stays, as its
  chart may be shared again).
- A saved chart that someone else deletes (or stops sharing) while it is open says so as a link
  to it would, and what is on screen stays as an unsaved chart. Learned from the chart list, a
  save, rename or share, a star, or one read of the chart when its window gets the focus back (at
  most every 30 seconds; no polling).
- Pointing at a comparison in the legend's head (or tapping it, which keeps it until tapped
  again) brings its curves and x-trace boxes forward and fades the others, so crossing curves of
  earlier batches can be followed.

### UX review round 3: storage switch, limits, bars

- Gateway page: a change of database connection or table prefix on a configuration with saved
  charts is stored only with **Switch Chart Storage** ticked in that very Save. The earlier
  confirmation (the same change saved again within 10 minutes) was remembered on the gateway, so
  a refused and cancelled edit could confirm a later Save in another session. The box is never
  kept, and nothing is remembered between Saves.
- Limits: shading beyond the limits no longer stays drawn after the limits change so the line is
  no longer beyond them (it showed on a range in the past until a reload). ECharts kept a custom
  series' old shapes when it drew none.
- Limits from the tag are called current on any range reaching back more than an hour, live or
  not (a live week, a day that ended a minute ago), not only on one ending before now.
- Limits dropped when the settings close say so in the field's words, in the pen's number format
  with large values grouped ("Hi 1,000,000,000.0 must be below HiHi 99.0").
- Bars of a rate (m³/h, kg/min, ...): the average comes first and the settings say why a sum of a
  rate is no total; the sum is called "the sum of stored values".
- A bar's cap label goes below a note flag, or a note period's title, it would cover, and the x-trace's box of a bar beyond
  the plot goes below the cap's label instead of over it.

### Chart, bars, x-trace and layout (UX review, round 2)

- No pen stays faded after its settings close (Done, ×, Escape, from the legend or the Pens tab,
  on any width). Live values replaced the chart's series every second while the fade stayed on
  the lines drawn, where taking it off no longer reached it.
- Bars: one beyond the plot gets a cap at the plot's edge with its value ("▲ 102,138.9 so far"),
  also said in the pen's line in the Pens tab. A bar the view cuts fades out towards that edge,
  left and right alike; only the period that holds now is drawn as still filling. Bars are
  drawn under the line pens.
- X-trace: a bar's box puts its period on a second line, in one format for every bar ("sum of
  27 Nov 05:00 to 06:00"), and no longer cuts the pen's name short; whether the period reaches
  beyond the view is in its tooltip. A box whose value and name do not fit goes on two lines.
  A comparison's box says a preset in the legend's words ("1 week earlier") and any other by the
  time of the value shown.
- Under 900 px an editor goes over the chart, which keeps its plots while it is open. Narrow but
  no phone, the side panel goes under the chart, which keeps its time axis and legend in view.
  Between 640 and 1000 px the toolbar keeps two rows with any range or comparison.
- On a phone Plots and View say their word beside the icon, and a pinned trace's readout says
  how many readings are below its fold.
- After a box zoom or a pan the hover reading is the time under the pointer again, on every
  chart of a sync group.
- A link to a chart that cannot be opened says a new (or empty) chart is shown in its place.

### UX review round 2: limits, favourites, time picker, gateway page

- Limits from the tag on a range that ends before now are the tag's setpoints now, not then: their
  labels read "Current Hi 82.0 %", the x-trace "▲ current Hi" ("above current Hi 82.0 %"), and the
  Limits section says so. Typed and bound levels are as given.
- HiHi and LoLo are drawn dash-dotted and 2 px, so they are never taken for an orange pen's line;
  a line beyond a limit is stitched with short white gaps, which shows on any pen colour and on the
  low stacked plots of a phone.
- The limits editor says what is in the fields now: after "abc" no stale "must be below Hi 30.0"
  or "Out of order" is left; 1e20 is "too large: at most 1e15"; a level typed out of order marks
  only its own field, naming the neighbour it clashes with ("must be above Lo 42.0").
- Favourites: a star is pending (faint, pulsing) until the gateway stores it, and a refused one
  says "Not saved" beside it. A star clicked right before a reload was lost (Perspective sends the
  click a few milliseconds later); it is now kept in the tab and sent again after the reload.
- Long chart titles take two lines in the Charts tab; the open chart's title shows whole on a
  click or tap and in its tooltip.
- Gateway page: changing the database or table prefix of a configuration with saved charts shows
  a warning in the edit drawer before Save, and the first Save's message starts "Not saved yet:
  12 saved charts would stop showing ... Save again within 10 minutes to switch."
- Time picker: with a wrong From, a wrong To is marked and explained too; a time out of range
  (27:61) or a day the month does not have marks only the field that is wrong.
- A calculated pen's expression under its name names its inputs by their legend labels
  ("derivative(Line1/Flow)"), not by the tag's tooltip; the stored expression keeps its pen ids.

### Chart, legend and time picker (UX review)

- A pen stays brought forward only while its settings are open or the mouse points at it in the
  legend (or the arrow keys move to it there). Opening Chart settings over a pen's settings, a
  tap on a touch screen, or the focus going back to the legend no longer left every other pen
  washed out. The pointer on the plot ends it too.
- Bars: a plot with bars shows zero on its axis; the period still filling is left out of the
  automatic range while finished bars are in view. A sum of a rate (m³/h, kg/min, ...) has no
  unit and says "sum of stored values"; a count has none either. The x-trace says what a bar is
  and its period; short of room the box shows the value only.
- Synchronised charts and the Time Range: a chart bound to a Time Range writes the time of its
  group back to it after a zoom, pan, Back or range picked, so the Time Range shows what the
  charts show (and its `from`, `to`, `start`, `end` and `value` follow). A chart cut to its
  configuration's maximum range says "Last 7 days, limited by configuration" instead of the
  group's "Last 30 days".
- Time picker by keyboard: the calendar and the quick ranges are one Tab stop each (arrow keys,
  Home, End, Page Up and Page Down in the calendar), Tab stays in the panel, From to Apply is
  about a dozen Tabs instead of 71. A From or To that does not read is marked (red edge,
  `aria-invalid`), says why under its field with a hint on expressions, and Apply is disabled
  until it reads; the other field keeps saying what it stands for. The quick range checked
  follows the range being picked.
- Time picker on a phone: Quick ranges and Custom range are two sections, one open at a time;
  the custom range opens scrolled to the range's days. The time zone's offset is easier to read.
- Phone legend: whole folders only (fewer columns when two would cut a label), no pencils (a
  pen's settings open from the Pens sheet or the Pens tab). The readout of a pinned trace takes
  the legend's room and scrolls, so the plot keeps its height.
- Dashboard tiles keep the date under the time axis (shorter plots instead of a scroll); a tick
  on the range's very start or end is labelled on every chart, drawn inward, so tiles with the
  same range agree.
- The legend's head folds comparisons that do not fit into "+N"; their labels are to the minute
  ("From 27 Nov 03:46"), and their shades are further apart.
- The toolbar keeps its layout while an editor is open (it follows the component's width, not
  the chart's); the narrow toolbar's eye button says "View".
- The side panel starts closed on a screen under about 900 px wide (it covered half the chart).
- A boolean's True is a deep teal and False grey on every chart, whatever the pen's place on it
  (True was blue, green or purple); state colours set on the gateway, the chart or a binding win.
- The "pinned trace" chip at a plot's edge no longer covers the axis's unit; a trace's time reads
  the same on a phone as on a desktop ("Fri 27 Nov 2026 18:14:43").

### Pen limits

- Up to four limits per pen, HiHi, Hi, Lo and LoLo, in the pen's settings (a Limits section): drawn
  as dashed lines with their level and value, a light band beyond them, or both. Hi and Lo are
  amber, HiHi and LoLo a heavier burnt orange; red stays for bad quality and alarms.
- From the tag: the setpoints of its enabled alarms (Above Setpoint alarms give Hi and HiHi, the
  lowest Hi; Below Setpoint alarms Lo and LoLo, the highest Lo; an Outside Setpoints alarm a Lo and a
  Hi; one alarm named as a HiHi or LoLo goes there), the setpoint in force also when it is bound.
  Every alarm of the tag counts (up to 500; a tag with more says so), and only one whose enabled
  setting reads as true. Or the engineering range as HiHi and LoLo, on request. A tag pen shows none
  until they are switched on.
- A tag's alarms are read only for pens that show limits from it (and while its pen's settings are
  open): browsing, history reads and other pens never wait for them. While a visible pen has a level
  from its tag, the tag is read again every 15 seconds, so a changed setpoint shows; with every
  level typed or off, or as a step lane, it is not. A reply to an earlier read never replaces a
  later one's, and a change of configuration drops what was read under the old one.
- Typed: any level can be typed instead (a decimal comma works) or left out; a level left empty
  shows the tag's value in grey with where it comes from; a level the tag does not give reads
  "Not set", greyed. A value typed out of order (HiHi below Hi) is not taken on: the chart and its
  link keep the last limits, each field concerned says what it must be ("must be above Hi 82.0"),
  **Restore the last limits** goes back, and closing the settings drops it and says so. Levels out
  of order on the tag itself are drawn as they are and pointed out.
- Beyond a limit the pen's line, points or bars take the limit's colour, and an x-trace box (or the
  phone readout) adds `▲ Hi` or `▼ LoLo` after the value. A line is also shaded from the limit out
  to the line and drawn with a halo there, so an excursion shows on a pen whose own colour is close
  to the limit's (the default amber and orange pens). It can be switched off per pen (**Mark the line
  beyond its limits**). Beyond
  means strictly beyond, on both sides alike (a value on a limit is inside it), and of two levels at
  one value the outer one counts, the same for colours, bands and the x-trace.
- Bars of a count or a sum per period are in other units than the pen: its limits are not drawn on
  them or named in the x-trace, and its Limits section says so (they apply again with another
  value per period).
- Automatic axes take in the limits near the data; a limit far off is noted at the plot's edge
  (`HiHi 1,000 ↑`) instead of flattening the line.
- The labels of all pens and axes in a plot are placed together, so they never cover each other
  (two pens with the same Hi get a label each), and keep clear of note flags at the top of the plot.
  Each label carries the pen's unit (`Hi 82.0 %`) on a light chip; on a plot with several pens it
  starts with a square in the pen's colour and, where the plot is wide enough, the pen's name.
  A pen's limit lines, bands and labels fade with it while another pen is pointed at in the legend.
- A limit is zero or a number from 1e-12 to 1e15 in size, the same check for typed, saved, linked,
  bound and tag values; anything else is no limit. An axis always gets two finite, distinct bounds.
- Bound pens pass limits in their binding (`limits: {"lo": 6.9, "hi": 7.3, "draw": "both"}`), shown
  until the chart switches them off. `initial.pens` take `limits` too.
- Limits are saved with the chart and kept in the link; older charts and links open as before.
- The sample project's tank level has four alarms and an engineering range, the line 1 temperature
  an Outside Setpoints alarm, and the lab pH bound pen limits.

### Synchronised charts

- Charts with the same `syncGroup` on a page share their time: pointing at one shows the
  trace and each pen's value at that time on the others, and a box zoom, wheel zoom, pan,
  range picked, Back, Reset, Go to now or Live in one moves them all. Pinned x-traces are
  shared too. Each chart keeps its own pens and axes. It works across embedded views and
  happens in the browser, without the gateway.
- A chart that follows a `range` prop (a Time Range component) moves its group when the
  range changes; a zoom in the group moves that chart too, until the next range.
- The sample project's `/sync` page: two charts and an embedded tile in one group under a
  Time Range, beside a tile in another group and one in none. The tile's configuration
  allows 7 days.
- A chart whose maximum range is shorter than the group's range keeps to it also after Back
  or Reset and on every live tick (it grew back to the group's range, which the gateway
  then refused to read); the group keeps its whole range in what it shares and in its zoom
  history, so that chart never shortens the others'.
- A chart that follows a Time Range and joins its group later (an embedded view that loads)
  moves the group to its range but keeps the x-traces pinned there; it no longer clears them.

### Two charts on one page

- Two charts on a page that kept the same `urlKey` (the default `pcu`) wrote one entry of the
  address: each opened with the other's pens and range after a reload or from a link. Now
  only the first keeps the key; the other stays out of the URL (it neither reads nor writes
  it), and in the Designer it says so and how to fix it (its own `urlKey`, or `urlState`
  off).
- The chart that stays out of the URL leaves the path alone too: a saved chart opened or saved
  in it no longer moves the address to that chart's page with the first chart's state in the
  fragment (a reload or a copied link then put the first chart's pens and range on it). Its
  Copy link opens the saved chart as saved, and a link to a saved chart's own page carries
  only that chart's entry. The sample's `/twocharts` page shows it: its second chart keeps
  the default `chartUrl`.

### Editors

- A pen's settings are an editor beside the chart instead of a form inside the Pens tab: a
  sheet in the side panel's place, so the chart stays in view (the chart makes room when the
  panel was closed) and shows every change at once. Previous and next (the header's arrows,
  or Alt+↑ and Alt+↓) step through the pens without closing it. It keeps everything the Pens
  tab had: colour, Show as with the Bars settings and state colours, name, unit, format, plot,
  axis, the place in the legend (Move up, Move down) and the expression of a calculated pen,
  and adds Shown on the chart and Remove from chart.
- A pencil on each legend entry opens its pen's settings (on hover and focus with a mouse,
  always on a phone or touch screen, and in the phone's Pens sheet). The pen being edited is
  brought forward on the chart and marked in the legend and the Pens tab.
- **Chart settings** (View > Chart settings…): plots, comparisons, data point markers, the
  min/max band, notes, alarms and traces in one editor.
- The calculated pen and comparison dialogs are editors too. One opened from another
  (a calculated pen's expression from its settings, Other times from Chart settings) goes back
  to it when it closes.
- On a phone (under 600 px) an editor takes the whole component, with a back button to the
  chart. The focus stays in an editor, Escape closes it, and the focus goes back to what
  opened it.
- With an editor or dialog open in each of two charts on a page, each keeps the focus in its
  own chart, so the two no longer pull it from each other (Tab stopped working there), and
  each closes back to the control that opened it.

### Saved charts

- After a chart was deleted, a new load of another saved chart's address could open the
  deleted one ("This chart was deleted." on an unsaved chart): Perspective may first hand
  over an earlier page's `chartId`. An address on the saved-chart route (`chartUrl`) now
  names its chart itself, and a `chartId` that changes while the chart starts opens once
  it is ready.

### Favourites

- Star a chart you can open (your own, or one shared with you) from the Charts tab or
  beside the chart's title. Favourites is the first section of the Charts tab. Anonymous
  sessions cannot star, and the star says so.
- Shared charts show how many people starred them (a count, never who); the chart list
  sorts by name or by most starred.
- A star whose chart was deleted or is no longer shared with you stays and says why
  ("Removed chart", "No access"), never the chart's title, until you take it off.
- Stars are kept in a new table, `<prefix>favourite`, created on the first start after the
  upgrade beside each configuration's chart table; saved charts are untouched.
- A database account that may not create that table leaves saved charts working: the
  Favourites section and the star say favourites are unavailable and why, and the
  configuration's status on the gateway page shows it. Once the table can be created, the
  next check (Test Connection, or a use a minute later) makes it, without a restart.
- A star belongs to its user exactly, as a chart belongs to its owner: on a database that
  compares text without case (SQL Server, MySQL), `Alice` and `alice` keep their own
  favourites, and a chart id typed in another case is still one star on that chart.
- Star, unstar and star again quickly: the star ends as last clicked, in the list and beside
  the title (one request at a time per chart, and a list read in between is not shown).

### Configuration

- Maximum pens, maximum range and maximum export points may be left empty: no limit. A new
  configuration starts with them empty; a configuration that has them keeps them.
- The Time Range component's `value` starts as its From and To, so charts bound to it have a
  range from the first moment a view shows (before, they showed a binding error for a moment).

### Time picker

- The time picker is a range picker with a calendar, after Mustry's own: the quick
  ranges beside From and To as a date and a 24-hour time, and two months of
  calendar (one on a narrow window, a sheet on a phone). Click the first day, then
  the last; a band previews the range, which ends at 24:00 of the last day. Now on
  To follows the clock. A relative range says that it stays relative when saved or
  linked; "Relative expression" brings back the typed From and To (`now-6h`,
  `now/d+6h`). A summary says what Apply will do, with the span; Cancel and Apply
  are in the footer, Enter applies and Escape cancels. With the span locked, a
  click on a day moves the range there. Shared by the chart and the Time Range
  component.
- `quickRanges` on the chart and on the Time Range component: the quick ranges as
  `{label, from, to}`, twelve by default (written out in new components), `[]` for
  none. The range button names a range from the list ("Early shift today").
- A quick range that does not read, or is longer than the configuration allows,
  is shown disabled with the reason instead of being left out; after the first
  click on the calendar, days that would make the range too long are disabled.
- Typed times take `24:00` as the end of a day (the next day 00:00).

### The legend

- The legend is under the time axis, a grid of columns as wide as the pens'
  labels need, up to three rows and then "+N more" (in place in a full chart, in
  a popover on a dashboard tile, in a Pens sheet on a phone). It works with 20
  pens.
- No values and no time in the legend: hovering no longer changes its items'
  width, so it no longer jumps. Values are in the x-trace boxes; the time is the
  trace's badge.
- Pens are named by their tag path, not the tag's tooltip: the folders all pens
  share are said once in the legend's head, each pen shows the rest, and a label
  short of room leaves out folders from its start but never the tag name, its
  folder or the folder that tells two pens apart. The same labels in the x-trace,
  step lane headers, the Pens tab (with the whole path), alarm list, notes,
  calculated pens and export columns.
- Swatches drawn as the pen is (dash, area, bars, points, a lane's colours); a
  hollow swatch for a pen without data in the range, ⚠ for an error.
- Pointing at a pen in the legend brings it forward on the chart and fades the
  others. Alt-click shows only that pen (again: every pen). Arrow keys move
  through the legend.
- Step lanes carry their state colour key in their header on the plot; a
  dashboard tile no longer lists them in its legend.
- A dashboard tile with its own range says it at its top right ("Last 24
  hours"); tiles that follow a Time Range component do not. The sample dashboard
  has a fifth tile with its own range.
- On a phone, a pinned trace's values take the legend's place, with ‹ › between
  pinned traces and × to remove one; no value boxes cover the plot.
- Bars per period say what a bar is: "sum per hour" in the legend, "sum 1,154
  pcs" in the x-trace with the period in its tooltip ("Sum of 09:00 to 10:00",
  "so far" for the period still filling).

### Bars per period

- A tag pen shown as bars can have one bar per so many minutes, hours, days, weeks or
  months, on the chart's clock and calendar, each the sum, average, median, minimum,
  maximum or count of the values stored in its period (Pens tab, the pen's settings,
  Bars). Read by the gateway from the historian's aggregates, or the stored values when it
  cannot (and for a median). The period still running is drawn lighter and read again
  every 30 seconds.

### Dashboards

- PowerChart Ultra Time Range: the time picker as a component of its own, writing `from`,
  `to`, `start`, `end`, `live`, `label` and `value`. A chart's new `range` prop follows
  it (or any `from`/`to` or `start`/`end` bound to it). The sample dashboard has one time
  range above its four charts.
- A clean chart's legend no longer reflows while hovering, so the chart below it no longer
  flickers.

### Comparisons with times of your own

- Up to four comparisons at once, the preset counting as one: View > Compare
  with > Other times… adds earlier start times (typed as in the time picker or
  picked on a calendar), each the chart's span from there, lined up with the
  chart's start. Kept as offsets from the start, so a live chart keeps comparing
  with the same stretch; saved charts and links keep them, older ones open as
  before. A time that is not before the chart's start is refused.
- The `compareTo` prop takes earlier starts from a binding (epoch ms or ISO
  text), such as the starts of earlier batches. The sample project has a Batches
  page that does this.
- Each comparison has its own dash and a lighter shade of the pen's colour, a
  legend entry and its own x-trace values; step lanes split into a strip per
  comparison while they fit. The View chip counts them ("vs 3 periods").

### Ways to show a pen, and state colours

- Each pen has a "Show as" choice in the Pens tab: line, step line, area, bars,
  points or state lane. It is saved with the chart and kept in links; a bound pen
  can ask for one with `style`.
- State colours for step lanes at three levels: per configuration on the gateway
  page (State colours, such as `Cleaning = #2f6fb0`), per pen on a chart (a colour
  per state in the pen's settings), and per state in a binding's `states` map. A
  binding wins over the chart, the chart over the configuration; states with no
  colour set keep their automatic one. The colours follow into the legend and the
  x-trace.

### UX round three: editors, side panel, favourites, sample and gateway page

- The sample project hides Perspective's app bar toggle, which floated over the chart's
  bottom right on a phone and covered a pen's Done button and a chart's star. The component
  keeps its editors' footers and the last rows of its side panel clear of anything the page
  floats over them, and of the device's safe area.
- Favourites: the empty state is one sentence with the star in it; a row shows its owner on
  a line of its own under the title; a phone's star is a 44 px target. Deleting a chart takes
  off the deleter's own star (others keep theirs, which says the chart was removed). Shared
  with me shows owners with a person icon, not a folder's.
- The tag tree names a tag as the legend names its pen, its tooltip in grey beside it; search
  results too.
- One plot rule in the Plots menu and Chart settings: a fourth unit switches one plot to a plot
  per unit and says so, with Undo; One plot picked by hand is kept with any number of units;
  only a chart too narrow for the axes side by side cannot have one plot.
- Calculated pen editor: Input A and Input B, each with its pen's whole path; a worked example
  of the calculation picked; the expression reference folded away. Pen settings say that
  changes show on the chart at once.
- The phone's Pens sheet heads its pens as the Pens tab does (Plot 1 with its units, Step
  lanes, Hidden), not "Plots".
- The sample configuration colours booleans: True purple, False grey.
- Gateway page: changing the database connection or table prefix of a configuration with saved
  charts is refused once with what happens to them (they no longer show); Save again to
  change it. The two fields' descriptions say so.

### UX round two

- Time picker after Grafana's: the range in words, From and To with relative
  expressions (`now-6h`, `now-1d/d`, `now/w`) or absolute times, a calendar,
  recently used and searchable quick ranges, back and forward by half the range,
  zoom out, Live, and Lock the span. Replaces the span buttons and the From and
  To fields.
- Plots menu: one plot, a plot per unit or a plot per pen; pens can be put in a
  plot by hand from the Pens tab (pick or drag), which lists them plot by plot.
- Tag tree like a file tree: providers, folders and tags with icons and a
  checkbox for "on the chart", keyboard navigation, drag a tag onto the chart.
- Notes are historian annotations on a pen's tag, shared with
  `system.historian.storeAnnotations` and `queryAnnotations`; they can be changed
  and deleted, and a configuration names the roles that may add them.
- Clean display (`display: "clean"`) for dashboards: only the chart.
- The gateway page moved to Services > PowerChart Ultra and reads like the
  platform's pages: a list with status cards, and create and edit on their own
  URLs, in sections.
- Dev stack: the Mustry TimescaleDB historian next to the Core historian, with a
  `timescale` configuration, a `/timescale` page and a clean `/dashboard`.
- A calculated pen's name follows its pens' names as their tag information loads.

### First version

- Perspective trend component on Apache ECharts: tag pens from any 8.3
  historian (raw, aggregated to the chart width with a min/max band), bound pens
  from props, calculated pens, period comparison.
- One time model: span presets, typed 24-hour range in the chart's time zone,
  span lock, Go to now, live appends without re-querying.
- Per-unit axes left and right with axis drag and scroll scaling, stack per
  unit, step lanes with state text, bad-quality bands, data point markers.
- Box zoom, pan, wheel and pinch zoom with Back and Reset; x-trace and hover
  readouts in each pen's unit and format, laid out without overlap.
- Saved charts with folders, private or shared with everyone or roles, owner and
  admin permissions checked on the gateway; save a copy, rename, revert, delete,
  a Changed mark; the full chart in the URL.
- CSV and Excel export of every stored point with pen names and real timestamps.
- Alarm overlay from an alarm journal, notes and bound annotations.
- Gateway page with named configurations: database connection, table prefix,
  roles, allowed historians, browse roots and limits, applied without restart.
- Sample project with `/trends` and `/trends/:chartId`, demo data and a bound-pen
  example from PostgreSQL.
