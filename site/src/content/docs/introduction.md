---
title: Introduction
description: What PowerChart Ultra is, who it is for, and how this manual is organised.
---

PowerChart Ultra is a trend component for Ignition 8.3 Perspective, made by
[Mustry Solutions](https://mustrysolutions.com). Integrators drop it on a view; operators and
engineers use it to look at history, compare periods, and keep the charts they make. It replaces
the built-in Power Chart for people who need data they can trust and charts they can save and share.

It is free and open source under the Apache License 2.0. There is no trial, no activation and no
fee per gateway. The module never contacts Mustry.

![A chart of a line's flow, pressure, temperature and tank level, with two state lanes](../../assets/trend.png)

## What makes it different

- **Raw data.** A pen reads every stored value from the historian. When a range holds more points
  than the chart is wide, the gateway asks the historian for one slice per pixel, drawn as a line
  with a min/max band. Zoom in and the raw points come back.
- **Honest gaps.** Bad quality is a gap with a red band. A time with nothing stored is a break in
  the line when the tag says how often it stores. A value is never drawn where there is none.
- **One time model.** There is no separate realtime and historical mode. You pick a range; if it
  ends at "now" the chart is live and appends new values as they arrive.
- **Saved charts.** A chart can be saved, put in a folder, starred, and shared with everyone or with
  roles. The full chart also lives in the page address, so a link opens exactly what you see.
- **Checked on the gateway.** Every request is checked against a named configuration on the
  gateway: which tags and historians a chart may read, who may save and share, and how large a
  chart may be. A typed or edited link cannot reach other tags.

## Two audiences

This manual has a part for each:

- **[Using the chart](/guide/chart/)** is for operators, process engineers and anyone who looks at
  trends: the time picker, pens, plots and axes, x-traces, bars, limits, comparisons, notes, saved
  charts, sharing, export and the phone layout.
- **[Integrating and administering](/admin/install/)** is for Ignition integrators and gateway
  administrators: installing the module, the gateway configuration page, putting the chart on views
  and pages, bound pens, dashboards, synchronised charts, historians, security and troubleshooting.

The **Reference** pages list every prop, every configuration setting and the exact rules for the
legend, bars, limits, calculated pens and the URL. Most of them are copied from the
[README](https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module#readme) when the site
is built, so the two never disagree.

## Requirements

- Ignition 8.3 with the Perspective module. Earlier versions are not supported.
- A database connection on the gateway if charts are to be saved. Without one, charts can be
  explored and shared as links, not saved.
- A historian for tag pens: any 8.3 historian provider works.

## Words used in this manual

| Word | Meaning |
|---|---|
| Pen | One series on the chart: a historian tag, a bound pen or a calculated pen. |
| Bound pen | A pen whose data a view binding supplies (SQL, LIMS, a script). |
| Calculated pen | A pen computed in the browser from other pens. |
| Plot | One area of the chart with its own value axes. A chart has one or more plots. |
| Step lane | A row under the plots for a boolean, state or text pen. |
| X-trace | A vertical line pinned at a time, with each pen's value there. |
| Configuration | A named set of rules on the gateway. Each chart names the one it uses. |
| Saved chart | A chart stored in the configuration's database, with an owner and a visibility. |
