---
title: Views and pages
description: Put the chart on a view, give saved charts their own page, and choose the configuration.
---

## Put the chart on a view

In the Designer, drag **PowerChart Ultra** from the palette (category *Mustry Solutions*) onto a view.
Give it room: in a flex container, let it grow. A new component starts with the 12 built-in quick
ranges written out in its props, ready to change.

The props you set first:

| Prop | Set it to |
|---|---|
| `configuration` | The name of a configuration on the gateway. Default: `default`. |
| `initial` | The chart shown without a saved chart or link: `{"pens": [{"path": "[default]Plant/Flow"}], "span": "8h", "live": true}`. Give a pen `"line": "step"` to show it as a step line (holds each value); unset, it is a line. |
| `timeZone` | An IANA zone such as `Europe/Brussels`, if the chart must not follow the browser's. |

Every prop is listed in the [props reference](/reference/props/).

## Give saved charts a page

A saved chart opens through a page whose URL holds its id. Add two pages to the project for the same
view:

| Page URL | View parameter |
|---|---|
| `/trends` | (none) |
| `/trends/:chartId` | `chartId` |

Then:

1. Add a view parameter `chartId` (text, default empty).
2. Bind the component's `chartId` prop to `view.params.chartId`.
3. Leave `chartUrl` at `/trends/{chartId}` and `newChartUrl` at `/trends`, or change both to the
   pages you made.

Open and Save use `chartUrl`. **New chart** and **Delete** use `newChartUrl`.
If no Perspective page matches the destination, the chart keeps the current page path.
With URL state on and its own key, the chart can then carry the saved id and edits after
`#pcu=`. If sign-in drops that fragment, reopen the original link after signing in.
Without a usable URL key, Copy leaves the clipboard unchanged when the page is missing.

The full chart state is also kept in the address after `#pcu=` (`urlState`, default on), so an
unsaved chart survives a reload and can be shared as a link.

## Choose the configuration

The `configuration` prop names the gateway configuration the chart uses. The gateway ignores writes
to it from the browser, but it trusts bindings. **Bind it only to values the browser cannot set**: not
to a URL or page parameter, nor to a session property a client script writes. Otherwise a user could
pick a looser configuration.

When the prop changes, the chart reads everything again under the new configuration. A saved chart on
screen goes, unless the view asks for it through `chartId` or the page's path; then it opens again
under the new one.

## A fixed trend

For an overview screen, set `readOnly: true`: no chart actions and no tag browser, only the pens in
`initial` (or the saved chart in `chartId`). Users can still zoom, pan and read traces. This is a
layout choice, not a permission: what a user may read and save is decided by the configuration.

For a dashboard tile with only the plot, see [Dashboards](/integrate/dashboards/).

## Realtime and historised tags

A tag that stores no history is listed in the tag tree and search marked **live**, unless the
configuration's **Hide Tags Without History** leaves such tags out. The chart's
`hideTagsWithoutHistory` prop decides that for one chart, so one view can chart realtime tags and
another only historised ones, on the same configuration:

| `hideTagsWithoutHistory` | Tags without history in the tag tree and search |
|---|---|
| `null` (the default), or anything but `true` and `false` | As the configuration's **Hide Tags Without History** says. An integer binding's `0` or `1` counts as this too. |
| `true` | Left out, whatever the configuration says. |
| `false` | Listed, marked **live**, whatever the configuration says. |

It changes only what is listed. The browse roots, excluded paths and allowed historians of the
configuration still decide what the chart may show and read, and a tag already on the chart, in a
saved chart or in a link stays. As with `configuration`, the gateway reads the prop itself and ignores
writes to it from the browser: set it in the view, or by a binding or a script. A bidirectional
binding lets such a write through, since it writes the binding's source, which then sets the prop on
the gateway.

## Events

| Event | Payload |
|---|---|
| `onChartSaved` | `{chartId, title}` |
| `onChartDeleted` | `{chartId}` |

## Output

The component writes `props.output`: `start`, `end`, `dataStart` (epoch ms), `live`, `chartId`,
`title` and `changed`. Bind other components to it, for example a label with the chart's title, or
the queries of [bound pens](/integrate/bound-pens/) to `output.dataStart` and `output.end`.

## The side panel

`panel` sets whether the side panel starts open and its width: `{"open": true, "width": 320}`. On
screens under about 900 px wide it starts closed whatever the prop says.
