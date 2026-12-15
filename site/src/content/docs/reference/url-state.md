---
title: "URL state"
description: "How a chart is kept in the address, and several charts on one page."
---

The chart (pens, range or live span, view options, x-traces, range brushes, notes) is encoded
after `#pcu=` as `<version>.<base64url JSON>`. Several charts on one page each need
their own `urlKey`: when two have the same, only the first keeps that entry and the other
stays out of the URL (its state is not kept in links or over a reload, and opening or saving
a chart in it leaves the address as it is; its links open a saved chart as saved). The Designer shows
a warning on that chart; the sample's `/twocharts` page shows what happens. The version keeps old links
opening after an upgrade; a link from a newer version says so instead of
guessing. A live chart stores its span, so the link opens on the present.

Signing in loads the page again on its path without the fragment (Perspective does so, 8.3.6).
So that an unsaved chart built before signing in is not lost, a chart of an anonymous session keeps
its entry in the browser tab (`sessionStorage`) as the page is left, and the next signed-in start of
the same page in that tab within 10 minutes opens it again, as if from a link. A signed-in session
keeps nothing, so signing out never brings a signed-in user's chart back. On a shared tab, such as
a kiosk, whoever signs in next in that tab within 10 minutes gets the unsaved chart the anonymous
session left there, read under their own permissions. A kept entry the module cannot read (from a
later version) is dropped without a message. A Designer save
keeps the chart on screen in a browser session already: the views are loaded again in the same page,
and the chart opens from its entry in the address.
