# Changelog

All notable changes to PowerChart Ultra. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow semver.

## [Unreleased]

### First version

- Perspective trend component on Apache ECharts: tag pens from any 8.3
  historian (raw, aggregated to the chart width with a min/max band), bound pens
  from props, calculated pens, period comparison.
- One time model: span presets, typed 24-hour range in the chart's time zone,
  span lock, Go to now, live appends without re-querying.
- Per-unit axes left and right with axis drag and scroll scaling, stack per
  unit, step lanes with state text, bad-quality bands, data point markers.
- Box zoom, pan, wheel and pinch zoom with Back and Reset; x-trace and hover
  readouts in each pen's unit and format, laid out without overlap.
- Saved charts with folders, private or shared with everyone or roles, owner and
  admin permissions checked on the gateway; save a copy, rename, revert, delete,
  a Changed mark; the full chart in the URL.
- CSV and Excel export of every stored point with pen names and real timestamps.
- Alarm overlay from an alarm journal, notes and bound annotations.
- Gateway page with named configurations: database connection, table prefix,
  roles, allowed historians, browse roots and limits, applied without restart.
- Sample project with `/trends` and `/trends/:chartId`, demo data and a bound-pen
  example from PostgreSQL.
