---
title: FAQ
description: Short answers to common questions about PowerChart Ultra.
---

### Is it really free?

Yes. The module is free and open source under the Apache License 2.0: no trial, no activation and no
fee per gateway.

### Which Ignition versions does it support?

Ignition 8.3 with the Perspective module. Earlier versions are not supported.

### Does it replace or extend the built-in Power Chart?

It replaces it. PowerChart Ultra is its own component, drawn with Apache ECharts. Inductive
Automation's Power Chart is closed source and is not extended. Both can be used in one project.

### Which historians does it work with?

Any 8.3 historian provider, because tag pens read through the platform's tag history API: the Core
historian, SQL historians, the Mustry TimescaleDB historian, Factry and others. See
[Historians, gaps and quality](/admin/historians/).

### Can I trend data that is not in a historian?

Yes, with bound pens: bind rows of time and value from a named query, a script or anything else. See
[Bound pens](/integrate/bound-pens/).

### Where are saved charts stored?

In tables of the configuration's database connection, created and extended automatically on any
database Ignition supports. See [Gateway configuration](/admin/gateway-configuration/#tables).

### Can users see tags they should not?

No. Every request is checked on the gateway against the configuration's tag roots and historians,
also for links typed by hand. See [Security and permissions](/admin/security/).

### Does it work on a phone?

Yes. The layout adapts to the component's width, touch pans and pinches, and a tap pins a trace whose
values replace the legend. See [Phone and tablet](/guide/mobile/).

### Does the module contact Mustry?

No. It never contacts Mustry or any other outside service.

### How do I put several charts on one page?

Give each its own `urlKey`. To share their time, give them the same `syncGroup`. See
[Several charts on a page](/integrate/several-charts/) and [Synchronised charts](/integrate/sync/).

### How do I report a bug or ask for a feature?

Open an issue on [GitHub](https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/issues).
