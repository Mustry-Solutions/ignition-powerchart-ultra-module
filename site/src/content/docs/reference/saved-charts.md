---
title: "Saved charts and sharing"
description: "Who owns a chart, who may open, change and share it, and how favourites work."
---

![A saved chart, shared with a role and starred, with the Charts tab](../../../assets/charts-tab.png)

For how to save, open and star charts, see [Saved charts and favourites](/guide/saved-charts/) and [Sharing and links](/guide/sharing/) in the user guide.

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

## Tags and the Charts tab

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

## Favourites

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
