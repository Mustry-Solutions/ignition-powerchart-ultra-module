---
title: Saved charts and favourites
description: Save charts with tags, find them by person or tag, see how often they are opened, and star favourites.
---

## Save a chart

Click **Save** in the title bar. Give the chart a **Title**, optional **Tags** (type one and press
Enter or a comma (a full-width or ideographic one too), or pick a suggestion; the configuration's tags come first, then those other charts
carry that a save would take), and pick **Who can open
it** (see [Sharing and links](/guide/sharing/)). A chart has up to 10 tags. When the configuration
offers only its own tags, the dialog says so and lists every one of them (a list you can scroll, narrowed
as you type, and one stop of the Tab key: the arrow keys, Home and End move in it, Enter or Space picks),
and Enter in the tags input picks the one you typed (else the first in the list). When it offers none,
the dialog says there are no tags to pick. A chart keeps its own tags all the same, also those that are
not the configuration's (such as a folder from before), and **Rename** lists one you took off under
**This chart's tags** so you can put it back. Otherwise it suggests 8 at a
time and says how many more you can find by typing. A tag the configuration does not
allow keeps the chart from being saved, and the dialog says why. **Save a copy** starts with the
chart's tags and says which it left out.

![The Save dialog's tags: the chosen ones as chips, suggestions under them](../../../assets/tags-input.png)

![The Save dialog, sharing with a role](../../../assets/share-dialog.png)

A saved chart keeps its pens and their settings, the range (a relative range such as "Last 8 hours"
stays relative), plots, comparisons, pinned traces, chart notes and view options.

You need to be signed in, and the gateway configuration may limit saving to some roles. A
configuration without a database connection does not save charts. Built a chart before signing in?
Sign in from the same browser tab within 10 minutes and the chart is still there, ready to save.
On a shared screen, whoever signs in next in that tab within those 10 minutes gets that chart.

## The Charts tab

![The Charts tab grouped by person: favourites, my charts and one heading per owner](../../../assets/charts-by-person.png)

- **Favourites**: the charts you starred, with their owner under the title, then stars whose chart
  can no longer be opened.
- **Group** by **Person** (the default): **My charts**, then under **Shared with me** one heading
  per person who shared charts with you, each person once (the configuration's admin role sees
  **Other people's charts** there: everyone else's). By **Tag**: a heading per tag, a chart under each of its tags,
  the untagged last. Or **None**: one list. A lock means private; people mean shared with roles; a
  globe means shared with everyone.
- **Sort** by **Name**, **Most viewed** (opens in the last 30 days), **Most starred** or **Least
  used**. Your browser remembers the group and sort you picked. While the open counts cannot be read,
  **Most viewed** and **Least used** are disabled, a line under the filters says why, and the list is
  sorted by name. When they are only busy for a moment (another list is reading them), the list keeps
  the counts and sort it showed while it reads them again; a chart saved or shared meanwhile shows no
  count and comes last in both orders, by name.
- Grouped by person or tag, a group shows its first 20 charts with **Show more** for 200 more at a time (the
  focus moves to the first of them), and
  **Show more groups** shows 30 more groups at a time.
- Each row has two lines: first whether it is private (a lock), shared with roles (people) or with
  everyone (a globe), the title, then its star and ⋯; under the title the owner (when grouped by tag
  or not at all), the tags that fit on one line ("+2" for the rest, all of them in the tooltip) and
  how often it was opened ("6 opens", left out when nobody opened it).
- A row's ⋯ has **Copy link to chart** and **Usage…** for everyone; the owner and the admin role also
  get **Rename…**, **Share…** and **Delete**. Rename and Share from a row change that chart, also
  while another chart is on screen.

## Hide people and close groups

Grouped by **Person**, click a heading (the chevron and the name) to close or open that person's
charts; **My charts** closes too. The heading says how many charts it holds, "1 of 2" while a filter
leaves some out: a filter never opens a closed group.

A person's ⋯ has **Hide <name>**. Their charts leave the list, and a line says "<name> hidden" with
**Undo**. Hidden people are under **Hidden people (n)**, at the end of the people and above Recently
deleted, closed until you open it. There each person is a closed, dimmed group you can open in place,
and ⋯ > **Show <name>** brings them back. **My charts** cannot be hidden.

- With a filter, the heading says how many of the hidden people's charts match ("Hidden people (2) ·
  3 match"), and "None match." says so when only they match, with a link that opens the section.
- A tag above the list counts only the charts the list shows.
- Favourites always show, also a hidden person's starred chart, and the chart on screen stays marked
  inside Hidden people.
- Hiding applies only when grouped by person; the admins' clean-up list ignores it.
- Your browser remembers who you hid and which groups you closed, for each configuration and user.
- Click tags above the list, or a tag in a chart's row, to keep only the charts that carry **all**
  of them. A picked tag stays until you click it again, also when no chart listed carries it. Many
  tags: the first ones show (the tags of charts listed before those no chart carries), the rest
  behind **more**. The filter box finds charts by title, tag or owner. The refresh button
  beside it (its tooltip says **Refresh**) reads the list again.

![Two tags picked: only the chart that carries both](../../../assets/charts-tag-filter.png)

## How often a chart is opened

Each row shows how often the chart was opened in the last 30 days (today and the 29 days
before, UTC dates); its tooltip says by
how many people and when it was last opened (nothing shows while nobody opened it, or while the list
could not read the counts). Click it, or **Usage…** in the row's ⋯ (or the chart menu for the chart on screen),
for its opens per week over the last 26 weeks (tap a week, or focus the weeks and use the arrow
keys, for its counts), the number of
people, when it was last opened, made and by whom. Opens are counted per day. A person is kept as a
keyed code, so the count of people is known but not who they are. A saved chart left on screen in a
visible tab, such as a display left open, sends a daily open about once an hour (a tab in the background
sends none, and one shown again after its hour sends one then), and the gateway counts at most one per
person, chart and UTC day (by its own clock) when such a request reaches it; all anonymous displays
together count such an open once a day. A
chart opened in the Designer is never counted. Opening a
chart again in the same minute of the clock (UTC) counts once, and the first open of a new day always
counts; all anonymous sessions together count as one person, though each session's
minute is its own. Opens are counted since the version that brought them: the
dialog says since when, and the tooltip of a chart not opened says "not opened since" that day (or
the first of the 400 days of opens kept, when later). When the gateway cannot read or write when counting
started (for example, its database user may not insert into the opens table), the list and the dialog
show no counts and say why.

![A chart's opens per week](../../../assets/chart-usage.png)

## Clean up as an admin

The configuration's admin role sees everyone's charts in the list, private ones too (the newest
5,000; the list says when there are more), and deletes any of them with **Delete** in its row's ⋯
menu, after a confirmation that names the chart; once deleted, its rows are gone at once and the focus moves
to the next row (or the filter box); the chart
on screen is deleted as ⋯ > **Delete** does, and what is on screen stays as an unsaved chart.
**Not opened in 90 days** asks the gateway for the charts nobody opened or saved since a cut-off
day and made before it, the least recently opened first, then the oldest, as one list with each
chart's owner, when it was last opened and when it was last saved. The cut-off is 90 days ago, or
the day counting started when that is later: the list is offered once opens have been counted for
30 days by the gateway's clock (before that a line under the filters says from when), and from 30 to 90 days it says **Not opened since** that
day and lists the charts made before it; while the list is on, the chip says the cut-off it was read
for. If the gateway could not count some opens since then, a warning above the list and in the
delete's dialog says since when: such a chart may have been opened (the gateway remembers opens lost
until they are written to the opens table, so a restart before that forgets them). Opening a chart, your own opens too, takes it off the list when the list is
read again. A delete from the list is checked as far as the gateway can tell, with **Recently
deleted** as the way back: when someone else opened the chart after the list was read, it is not
deleted ("This chart was opened since the list was read") and the list is read again; your own opens
to look at it first do not count. When the opens the list was built from are gone (the opens table
was wiped or made again since), a delete says "Opens are counted afresh since the list was read":
read the list again. ⋯ > **Delete** of a chart the list shows is checked the same way. **Recently
deleted** stays under the list. Once on, the list
stays on until you turn it off with its chip or **Clear filters**, also when the Charts tab could not
read the opens this time; it goes when counting is too young or you lose the admin role, and when the
configuration changes or the side panel closes. Owners delete their own charts from the list the same way.

## Restore a deleted chart

The toast that says a chart was deleted has **Undo** for 8 seconds, and reminds you that the chart is
also in **Recently deleted** for 30 days. Undo works also when you opened another chart before the
delete was answered. Undo restores the chart and replaces nothing on screen: when it was the one on
screen (deleted from the chart menu or from its row) and the unsaved copy left there is still on
screen, that copy becomes the saved chart again, with any changes you made kept and marked
**Changed**; otherwise it says to open it from the Charts tab. **Restore** in Recently deleted does not
do that: open the restored chart from the list. On a read-only view Undo is not offered, and is refused if the view turned
read-only since; there **Restore** in Recently deleted shows disabled, with the reason "Read only here" in its row.

**Recently deleted**, at the bottom of the Charts tab, lists the charts deleted in the last 30 days
(your own; the admin role sees everyone's), the last deleted first; its heading says how many while
it is closed ("Reading…" while it is read), and it stays there when the list of charts cannot be read. It shows 500 at a time, and **Show more** reads the next
500; when the list is read again it keeps as many as it shows then, a page you just added included,
and **Show more** clicked while it is read again waits for it, so no row is skipped or shown twice. Each row says when the chart was
deleted and by whom: "you" for your own delete (by the same identity provider and user name), the user
name to the admin role, and "an admin" to anyone else ("you or an admin" for your own chart deleted
before who deleted it was kept). **Restore** brings a chart back as it was saved, with its tags, sharing and
stars, under its old link, if it was not deleted again or changed since the list was read. A restore
counts as a save, so the chart stays off the clean-up list for 90 days. Owners restore while they
may save charts; the admin role restores any. Each row says until when it can be restored, with the
time ("Restorable until Sun 10 Jan 2027 09:00"). When that time passes, its
**Restore** is disabled and says why, also when the panel stayed open. The time left is the gateway's, counted
down in the browser, so a computer clock running ahead or behind changes nothing, and the gateway still decides.
Recently deleted opened again after a few minutes is read again. **Restore** is offered for 30 days. After that the
deleted chart's row stays in the chart database (it is not removed), but it can no longer be restored
from the Charts tab.

Click a chart to open it. The address bar then holds its link (such as `/trends/<chart id>`).

## Change a saved chart

| Action | Where |
|---|---|
| Save the changes | **Save** (the title shows **Changed** while there are changes) |
| Keep the original and save as new | ⋯ > **Save a copy…** (anyone who can open a chart may copy it) |
| Rename or change its tags | ⋯ > **Rename…**, or **Rename…** in its row's ⋯ in the Charts tab |
| Share or make private | **Share** in the title bar, or **Share…** in its row's ⋯ |
| Throw away the changes | ⋯ > **Revert to saved** |
| Start an empty chart | ⋯ > **New chart** |
| Delete | ⋯ > **Delete…**, or **Delete** in its row's ⋯ in the Charts tab, with confirmation |
| Copy its link | ⋯ > **Copy link** (what is on screen), or **Copy link to chart** in its row's ⋯ (the chart as saved) |

Owners change and delete their own charts; the configuration's admin role manages every chart.
Someone else's chart you can open, you can copy.

If someone deletes or stops sharing a chart you have open, the chart says so, and what is on screen
stays as an unsaved chart that you can save as a new one.

If two people save the same chart, the second save is refused as a conflict rather than overwriting
the first.

## Favourites

Star a chart with the star at the end of its row in the Charts tab, or the star beside the open
chart's title. Starring changes nothing of the chart, so it needs no save role; anonymous sessions
cannot star.

- A shared chart shows how many people starred it. Only a count, never who.
- A star stays when its chart is deleted (yours too, when you delete it) or no longer shared with you.
  It then says why ("Removed chart", "No access") without the chart's title. **Clear removed** takes
  off the stars of charts that can no longer be restored (deleted more than 30 days ago, by the gateway's
  clock) at once; the
  star of a chart deleted lately stays, as a chart restored comes back with its stars.
- At most 500 favourites per user and configuration.

The full rules are in the [saved charts reference](/reference/saved-charts/).
