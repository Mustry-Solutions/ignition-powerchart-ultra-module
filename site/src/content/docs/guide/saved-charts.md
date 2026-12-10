---
title: Saved charts and favourites
description: Save charts with tags, find them by person or tag, see how often they are opened, and star favourites.
---

## Save a chart

Click **Save** in the title bar. Give the chart a **Title**, optional **Tags** (type one and press
Enter or a comma, or pick a suggestion; the configuration's tags come first), and pick **Who can open
it** (see [Sharing and links](/guide/sharing/)). A chart has up to 10 tags. When the configuration
offers only its own tags, the dialog says so and suggests those.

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
- **Group** by **Person** (the default): **My charts**, then one heading per person who shared
  charts with you, each person once. By **Tag**: a heading per tag, a chart under each of its tags,
  the untagged last. Or **None**: one list. A lock means private; people mean shared with roles; a
  globe means shared with everyone.
- **Sort** by **Name**, **Most viewed** (opens in the last 30 days), **Most starred** or **Least
  used**. Your browser remembers the group and sort you picked.
- Click tags above the list to keep only the charts that carry **all** of them. The filter box finds
  charts by title, tag or owner. **Refresh** reads the list again.

![Two tags picked: only the chart that carries both](../../../assets/charts-tag-filter.png)

## How often a chart is opened

Each row shows an eye with how often the chart was opened in the last 30 days; its tooltip says by
how many people and when it was last opened. Click it (or ⋯ > **Usage…** for the chart on screen)
for its opens per week over the last 26 weeks, the number of people, when it was last opened, made
and by whom. Only counts are kept, never who opened a chart. The same person opening the same chart
within a minute counts once.

![A chart's opens per week](../../../assets/chart-usage.png)

## Clean up as an admin

The configuration's admin role sees every chart in the list, private ones too, and deletes any of
them with the bin at the end of its row (after a confirmation). **Not opened in 90 days** lists the
charts made more than 90 days ago that nobody opened since, the least used first. Owners delete
their own charts from the list the same way.

Click a chart to open it. The address bar then holds its link (such as `/trends/<chart id>`).

## Change a saved chart

| Action | Where |
|---|---|
| Save the changes | **Save** (the title shows **Changed** while there are changes) |
| Keep the original and save as new | ⋯ > **Save a copy…** (anyone who can open a chart may copy it) |
| Rename or change its tags | ⋯ > **Rename…** |
| Share or make private | **Share** in the title bar |
| Throw away the changes | ⋯ > **Revert to saved** |
| Start an empty chart | ⋯ > **New chart** |
| Delete | ⋯ > **Delete…**, or the bin in its row of the Charts tab, with confirmation |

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
- A star stays when its chart is deleted or no longer shared with you. It then says why
  ("Removed chart", "No access") without the chart's title. **Clear removed** takes off the stars of
  deleted charts at once.
- At most 500 favourites per user and configuration.

The full rules are in the [saved charts reference](/reference/saved-charts/).
