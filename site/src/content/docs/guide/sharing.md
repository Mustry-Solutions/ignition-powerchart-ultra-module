---
title: Sharing and links
description: Share a saved chart with everyone or with roles, and share any chart as a link.
---

There are two ways to share a chart: share a **saved chart** so others find it in their Charts tab,
or send a **link** to what is on screen.

## Share a saved chart

When you save, or with **Share** on a saved chart, pick who can open it:

- **Only me (and admins)**: private.
- **Everyone, signed in or not**: anonymous sessions included.
- **Users with these roles**: pick roles from the list (the roles of your identity provider's user
  source) or type them.

The gateway configuration may limit sharing to some roles. Shared charts appear under **Shared with
me** in the Charts tab of the people who may open them. Only the owner (and the admin role) can
change or delete the chart; others can save a copy.

Roles match by name, whatever user source a user signed in through.

## Share a link

**⋯ > Copy link** copies a link to what is on screen: the pens (by tag path), the range, plots,
comparisons, traces and chart notes travel in the link itself. So a link works for an unsaved chart
too.

- A link to a saved chart opens the saved chart.
- A relative range ("Last 8 hours") stays relative, so the link opens on the present.
- The address bar always holds the chart's state after `#pcu=`, so copying the address works too.

## What the recipient sees

Every read is checked against the recipient's own access on the gateway. A link carries tag paths,
not data: someone who may not read a tag does not see it, whatever the link says. A typed or edited
link cannot reach tags outside the configuration's roots and historians.

A link to a saved chart that cannot be opened says why: no access, deleted, or does not exist. It
never shows the chart's title.

A link from a newer version of the module says so instead of guessing; links from older versions
keep opening after an upgrade.

The encoding is described in the [URL state reference](/reference/url-state/).
