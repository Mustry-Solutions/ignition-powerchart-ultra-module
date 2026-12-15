---
title: "Gateway configuration"
description: "Named configurations on the gateway: database, roles, historians, tag roots, limits, state colours, alarm journal, and the chart tables."
---

![The gateway page: the configurations with their status](../../../assets/gateway-page.png)

![The edit drawer of a configuration](../../../assets/gateway-edit.png)

Every setting, with its key in `config.json`, is in the [configuration settings reference](/reference/configuration/).

![The row menu: Edit, Rename, Duplicate, Test Connection, Disable and Delete](../../../assets/gateway-menu.png)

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
| Hide tags without history | Off (the default): the tag browser and search list tags that store no history too, marked `live`; such a tag charts its live values while the chart is open. On: they are left out of the tag browser and search, so operators only find tags with history. A tag whose history settings cannot be read is still listed. Only what is listed changes: such a tag already on a chart, in a saved chart or a link stays and keeps showing live values. A chart's `hideTagsWithoutHistory` prop overrides this setting for that chart, either way (see [Component props](/reference/props/)): one view can list realtime tags while another lists only tags with history. |
| Maximum pens, range (days), export points | Limits per chart: 1 to 200 pens, 1 to 36,600 days, 1,000 to 20,000,000 points. Empty (the default): 200 pens, no limit on the range (a chart still shows 100 years at most, from 1 February 1970 to 31 December 9999, and the gateway reads no range beyond that), 20,000,000 points per export. |
| State colours | Colours of step-lane states for every chart of this configuration, one per line: a state's value or label, then a colour, such as `Cleaning = #2f6fb0` (case does not matter; `True` and `False` name booleans). States not listed get an automatic colour. A chart can set its own colours per pen, and a binding per state (see [Bound pens](/integrate/bound-pens/)); a binding's colour wins over the chart's, and the chart's over the configuration's, also when one names the state by its value and the other by its label. |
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

## Tag read permissions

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

## Tables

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
