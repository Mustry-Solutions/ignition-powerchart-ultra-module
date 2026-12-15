---
title: "Development"
description: "Build the module, run the dev stack and the tests."
---

Requirements: Docker, JDK 17 (plus JDK 25 to build for the Ignition 2027 beta), Node is
downloaded by the build.

```bash
./gradlew build          # module (.modl), Java unit tests, Jest tests
cd web && npm test       # Jest only
ops/setup.sh             # fresh dev stack, fully unattended (gateway :9188, PostgreSQL :5437)
ops/deploy.sh            # rebuild and reload into the running gateway
ops/e2e.sh               # redeploy and run the Playwright suite
ops/e2e.sh --fresh       # what CI runs: fresh stack, then the suite
```

**Ignition 2027 beta.** Source `ops/ignition-2027.env` first and the scripts work as usual
in that shell, on a 2027 gateway beside the 8.3 one: its own containers, volumes, ports
(gateway :9227, PostgreSQL :5427) and modules folder (`ops/modules-2027/`), and a module built
against the 2027 SDK on Java 25 (JDK 25 must be installed: a macOS install, or one under
`~/.local/jdks`, which `ops/lib.sh` points Gradle at).

```bash
source ops/ignition-2027.env && ops/e2e.sh --fresh
```

The TimescaleDB historian's 8.3 build is refused by 2027, so by default the 2027 stack runs on
the Core historian and the suite skips the historian's tests (`PCU_TIMESCALE=off`). Its 2027 build
is staged instead when `TSDB_MODL` names that unsigned `.modl`; `PCU_TIMESCALE=required` then makes
the suite run the historian's tests. Setup refuses a file that is not the historian, is signed, or
is built for another Ignition line than the gateway's:

```bash
source ops/ignition-2027.env
TSDB_MODL=/path/to/TimescaleDB-Historian-2027.unsigned.modl PCU_TIMESCALE=required ops/e2e.sh --fresh
```

Both stacks bind-mount the same
`sample/project`, and `build/` and `e2e/test-results` are shared: run one build and one suite at
a time, and review the diff of anything a 2027 Designer saves into the sample project. To move to
a new beta, change the image and SDK in `ops/ignition-2027.env` and run `ops/e2e.sh --fresh`.
The **Ignition 2027 beta** workflow runs **E2E Ignition 2027 beta (advisory)** nightly
on `main` and on demand from GitHub Actions.

`ops/setup.sh` signs the module with a local dev certificate, accepts it and
the EULA without the wizard, seeds the dev config (file secret provider,
PostgreSQL connection, Core historian, alarm journal, configurations `default`,
`restricted` and `timescale`) and starts the sample project, which creates demo
users, tags and 30 days of history, and a few notes through
`system.historian.storeAnnotations`. The demo's analog tags store a value a
minute, the rate of the history it backfills, so a bar's sum of stored values is
the same kind of number for the hour still running as for the hours before it.

The stack also runs the Mustry TimescaleDB historian (provider `Timescale`, in
the PostgreSQL container, which has the TimescaleDB extension) when its checkout
sits next to this one (`../timescaledb-historian-module`, or set
`TSDB_MODULE_DIR`). Setup stages its unsigned build (built once if missing;
`TSDB_REBUILD=1` builds it again) and the sample project fills
`[default]PowerChartTimescale` with history and notes on it, for the `/timescale`
page and the `timescale` configuration. Without the checkout the stack runs on
the Core historian only. Demo users: `alice` (Operator), `bob` (Engineer), `carol` (Engineer,
Lead), password `Trend-Demo-2026`; gateway admin `admin` / `password`.

The sample project hides Perspective's app bar toggle (session property
`appBar.togglePosition` set to `hidden`): it floats over the bottom right of the
page and covered buttons on a phone. In a project of your own that keeps it, the
component lifts its editors' buttons and the last rows of its lists clear of it
(and of the device's safe area).

The sample project's pages on the local dev stack that `ops/setup.sh` starts (port 9188 on
your own machine, not a public site):
<http://localhost:9188/data/perspective/client/powerchart/trends> (Core historian, with the
bound pens Lab pH, Lab turbidity and Batch yield), `/timescale` (TimescaleDB historian), `/dashboard` (clean charts),
`/overview`, `/restricted`, `/batches`, `/sync` (synchronised charts), `/dark` (the dark theme),
`/twocharts` (two charts with one `urlKey`); for the end-to-end tests `/limited` (a chart bound
to a Time Range longer than it allows), `/ownrange`, `/pinned` (a tile beside a saved chart's
page), `/switch` (a chart whose configuration two buttons switch), `/pair` (two editable charts,
each with its own `urlKey`, on one saved chart's page), `/late`, `/longtext` and `/themed` (colours set in a component's style); and the dev
gateway's PowerChart Ultra page at
<http://localhost:9188/app/services/powerchart-ultra>.
