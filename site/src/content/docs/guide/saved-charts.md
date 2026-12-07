---
title: Saved charts and favourites
description: Save charts in folders, open, rename, revert, copy and delete them, and star favourites.
---

## Save a chart

Click **Save** in the title bar. Give the chart a **Title**, an optional **Folder** (such as
`Line 1/Pumps`), and pick **Who can open it** (see [Sharing and links](/guide/sharing/)).

![The Save dialog, sharing with a role](../../../assets/share-dialog.png)

A saved chart keeps its pens and their settings, the range (a relative range such as "Last 8 hours"
stays relative), plots, comparisons, pinned traces, chart notes and view options.

You need to be signed in, and the gateway configuration may limit saving to some roles. A
configuration without a database connection does not save charts. Built a chart before signing in?
Sign in from the same browser tab within 10 minutes and the chart is still there, ready to save.
On a shared screen, whoever signs in next in that tab within those 10 minutes gets that chart.

## The Charts tab

![Favourites, my charts and charts shared with me](../../../assets/charts-tab-panel.png)

- **Favourites**: the charts you starred, with their owner under the title, then stars whose chart
  can no longer be opened.
- **My charts**: your own charts, by folder. A lock means private; people mean shared with roles; a
  globe means shared with everyone.
- **Shared with me**: charts others shared, by owner and the owner's folder.
- **Filter charts** finds charts by title, folder or owner. **By name** and **Most starred** sort the list.
  **Refresh** reads the list again.

Click a chart to open it. The address bar then holds its link (such as `/trends/<chart id>`).

## Change a saved chart

| Action | Where |
|---|---|
| Save the changes | **Save** (the title shows **Changed** while there are changes) |
| Keep the original and save as new | ⋯ > **Save a copy…** (anyone who can open a chart may copy it) |
| Rename or move to a folder | ⋯ > **Rename…** |
| Share or make private | **Share** in the title bar |
| Throw away the changes | ⋯ > **Revert to saved** |
| Start an empty chart | ⋯ > **New chart** |
| Delete | ⋯ > **Delete…**, with confirmation |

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
