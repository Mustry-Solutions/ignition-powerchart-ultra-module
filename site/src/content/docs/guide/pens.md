---
title: Adding pens
description: Put historian tags, bound pens and calculated pens on the chart.
---

A pen is one series on the chart. Pens come from three places, freely mixed on one chart:

- **Tag pens**: historian tags you pick in the tag tree.
- **Bound pens**: data the view supplies through a binding, such as lab results from a database.
- **Calculated pens**: expressions over other pens, worked out in the browser.

## The tag tree

The **Tags** tab shows tag providers, folders and tags as a tree, starting at the roots the gateway
configuration allows. Tags outside those roots are never shown and cannot be read.

![The tag tree with five tags on the chart](../../../assets/tag-browser.png)

Each tag shows a data type icon, its name, its tooltip (friendly name) in grey, and its unit. A tag
that stores no history is marked **live**: on the chart it shows its live values while the chart is
open, and nothing before. The gateway configuration can leave such tags out of the tree and the
search (**Hide Tags Without History**), and a view can decide that for its own chart, either way, with
the chart's `hideTagsWithoutHistory` prop (see
[Realtime and historised tags](/integrate/views-and-pages/#realtime-and-historised-tags)).

- **Tick** a tag to put it on the chart; untick it to take it off. The tick shows which tags are
  already on the chart.
- **Drag** a tag onto the chart to add it.
- **Arrow keys** move through the tree; Right opens a folder, Left closes it.

## Search

Type in **Search tags by name or path** to find tags anywhere under the allowed roots. Results
show the tag's whole path. A search ends after 30 seconds with what it found.

## Bound pens

When the view binds pens to the chart (see [Bound pens](/integrate/bound-pens/) for integrators),
they are listed under **Bound pens** in the Tags tab, with a chain icon. Tick one to show it. A
bound pen the view marks as visible is on the chart when it opens.

## Calculated pens and conditions

**+ Add…** at the foot of the Pens tab adds a pen worked out from others, or a condition: when
something is true, as periods. See [Calculated pens](/guide/calculated-pens/) and
[Conditions, Chain View and Capsule Time](/guide/conditions/).

## How many pens

The gateway configuration sets the most pens a chart may have (at most 200). A tag that would go
past it is not added, and the chart says so.

## Taking a pen off

Untick its tag, use the × beside it in the **Pens** tab, or **Remove from chart** in its settings.

## Names in the legend

A tag pen is named by its tag path, not its tooltip, because real tags are often called `PV`, `SP` or
`OUT`. The folders all pens share are written once at the left of the legend's head, so each pen
shows only the rest (`Line1/Flow`). You can give a pen a name of its own in its
[settings](/guide/pen-settings/).
