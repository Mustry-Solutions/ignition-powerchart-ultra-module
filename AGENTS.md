# AGENTS.md

PowerChart Ultra is a free, open source (Apache-2.0) Ignition 8.3 module by
Mustry Solutions. It adds a Perspective trend component that replaces the
built-in Power Chart for people who need trustworthy data and saved,
shareable charts. Module id `com.mustrysolutions.powerchartultra`; Java
packages match.

## Product decisions (agreed with Jasper, 2026-11-25)

- **Name:** PowerChart Ultra. "Power Chart Pro" is a third-party module by
  krautomasjon; never use that name.
- **Shape:** a Perspective component that integrators drop on a view. A saved
  chart opens through a project page such as `/trends/:chartId`, with the page
  parameter bound to the component's `chartId` prop. Ship a sample project
  with that page so it works almost out of the box.
- **Engine:** our own component on Apache ECharts. IA's Power Chart is closed
  source and is not extended. Build the UX from the decisions in this file;
  do not copy code from other applications.
- **Licence:** free and open source, `isFreeModule()=true`, Apache-2.0, in this
  standalone repository (not the commercial `ignition-modules` monorepo).
- **Ignition:** 8.3 only, from 8.3.0. The build compiles against the 8.3.0 SDK
  (`module.xml` minimum 8.3.0); a platform API added in a later 8.3 release is
  reached by name and given a fallback (see `ConfigurationActions`). Full CI runs gateway tests
  against both 8.3.0 and 8.3.6. Four Playwright shards per gateway (8.3.3 and 8.3.6) each start
  their own stack with the same dev-signed module. Keep shared fixtures together by file. See
  RELEASING.md for when a release PR or a merge can reuse a successful run. Manual CI runs in full.
- **Ignition 2027 beta:** a separate `.modl`, built from the same code against the
  2027 SDK on Java 25 (`ops/ignition-2027.env` names the beta), because Ignition
  gates modules on the year version. It ships only as a GitHub prerelease
  `BETA for Ignition <sdk>` from a tag `vX.Y.Z-ignition<sdk>` (RELEASING.md). The
  **Ignition 2027 beta** workflow runs nightly and on demand. Its job
  **E2E Ignition 2027 beta (advisory)** is never a required
  check while 2027 is in beta, but the beta release reads it. The 8.3 build stays
  the default and must not change for 2027; a 2027 API difference is reached by
  name, as for 8.3 releases.

### Pens

Pens come from two routes, freely mixed on one chart:

1. **Selected pens:** the user picks historian tags in the tag browser. Reads
   go through the 8.3 historian query API on the gateway, so any historian
   works (Core, SQL Historian, Mustry TimescaleDB, Factry, ...).
2. **Bound pens:** integrators bind a pen's data (for example with a script
   binding or a named query) in a documented format, so SQL, LIMS, lab or
   calculated data can be trended. Document the exact format (rows of
   timestamp and value, with optional quality, min and max, plus pen metadata
   such as name, unit, format and colour) in the manual, with examples.

Realtime tags give live values. Live mode appends incrementally; it never
re-queries and resamples the whole window, so values do not jitter.

### Saved charts and sharing

- A chart belongs to the Perspective session user (identity provider name plus
  username, as stored since v1; the share dialog's roles come from the identity
  provider's user source, `charts/ShareRoles`).
- Visibility: private, shared with everyone, or shared with specific roles.
- Anonymous sessions can explore and open shared charts but cannot save.
- Owners edit and delete their charts. An admin role from the configuration
  manages every chart.
- Actions: save, save a copy, rename, share or make private, revert to saved,
  delete with confirmation, and a "changed" mark while the chart on screen
  differs from the saved one.
- Tags: a chart carries up to 10 tags; a configuration offers its own and may
  keep users to those. The Charts tab groups by person or tag and filters on tags.
- Open counts: each open of a saved chart is counted per day, a person kept as
  a keyed code (never who), so the list shows opens and people over 30 days and
  a chart's opens per week. A saved chart left on screen in a visible tab sends a
  daily open about once an hour (a hidden tab none, one shown again after its hour one then), and the gateway counts at most one per viewer, chart and UTC day
  (by its own clock) when such a request reaches it, so a display left open is not
  unused (the first open of a day always counts). The opens lost follow the chart table by a random id it holds in its counting
  start's marker row (written once, never changed), never its owning configuration, the connection's name or its
  URL (Jasper, 2026-12-10: decision AG). The viewer key and the opens lost are one gateway's
  own: a redundant pair's backup counts a person again as another viewer after
  a failover.
- Admin clean-up: an admin lists the charts nobody opens (read on the gateway,
  least recently opened first) and deletes any chart from the list.
- Recently deleted and Restore: a delete keeps the chart's row and every star;
  the Charts tab lists the charts deleted in the last 30 days (the user's own,
  every one for an admin) and restores the deletion a row shows, whole, its
  stars with it; a delete's toast has Undo, which only restores: it never opens
  or replaces a chart, and puts the deleted chart's copy still on screen back on
  the restored chart, edits kept.
- The full chart state also lives in the URL, so an unsaved chart can be
  shared as a link. A chart that cannot be read says why (no access, removed,
  not found) and never leaks its title.

### Gateway configuration

A gateway page lists named PowerChart Ultra configurations, each with at
least: database connection (an Ignition DB connection, picked from a list),
table prefix, admin role, roles allowed to save and share, allowed historian
providers and tag browser root, maximum pens and maximum range. The component
has a `configuration` prop naming the configuration it uses. Tables are
created and migrated automatically with Ignition's `DBTableSchema` on any
database Ignition supports, with the prefix in front of each table name.
A change applies without a gateway restart.

### Features

- Tag browser with search, friendly names and an "already on the chart" mark.
- Pens with engineering units, number format and colour; per-unit axes, left
  and right; auto-range on visible pens only; drag an axis to scale it.
- Stack and unstack pens into separate plots in one click.
- Raw as-stored data for many pens, automatic aggregation sized to the chart
  width, min/max band; bars per period.
- One time model: span presets, absolute range, span lock, "Go to now", live
  toggle. No separate realtime and historical modes.
- Readable time axis: full date and time labels, logical tick boundaries,
  24-hour clock, the chart's time zone.
- Zoom and pan (box zoom, wheel, axis drag) with history and reset; the drag
  tools (box zoom, pan, range brush) as one segmented control.
- X-trace with values in each pen's units and format; traces stay at their
  timestamp while panning; no overlapping boxes.
- Range brush: per-pen statistics over a span, in columns the user picks.
- Boolean and discrete pens as step lanes, with text values for enums and
  strings.
- Data point markers, gaps and bad quality shown clearly.
- Saved charts, URL state and sharing as above.
- CSV and xlsx export with pen names and real timestamps (raw, full range).
- Loading and "no data" states.
- Calculated pens and conditions, added from the Pens tab: Ignition's
  expression language over named inputs, with trend functions (`derivative`,
  `delta`, `previous`, `movingAvg`); a condition's periods (capsules) as a lane
  above the plots with shading, a minimum duration and bridged gaps.
- Chain View (a condition's capsules end to end, the cuts between them marked)
  and Capsule Time (its capsules over each other from their start).
- Period comparison (the same pens shifted by a day, week or year, or from
  earlier starts).
- Alarm and annotation overlays.
- Tags for saved charts (they replace folders; a chart from before keeps its
  folder as a tag).
- Recently deleted with Restore, and Undo on a delete.
- Synchronised charts and the Time Range component.
- Mobile-friendly layout.
- Runtime restrictions from the configuration: no typing of arbitrary tag
  paths outside the allowed providers and root.

### UX decisions (Jasper, 2026-11-26)

- **Tag tree** like Ignition's Power Chart tag browser: providers, folders and
  tags as a tree with chevrons, icons and a checkbox for "on the chart"; drag a
  tag onto the chart.
- **Plots** chosen in one menu: one plot, a plot per unit, a plot per pen, or by
  hand per pen (Pens tab, grouped by plot).
- **Time picker like Grafana's**: one button with the range in words, From and
  To with relative expressions (`now-6h`, `now/d`), a calendar, quick ranges,
  arrows by half the range, zoom out, Live. The mouse wheel zoom stays as it is.
- **Notes are historian annotations** on a pen's tag (`system.historian`
  interop), so they work with every historian that keeps annotations.
- **Clean display** (`display: "clean"`) for dashboards: only the chart.
- **Gateway page** is native (Jasper, 2026-11-26: "a normal config from Ignition,
  like we have for RabbitMQ"): the platform's own resource list, create wizard,
  edit drawer and generated form, not an imitation of them.
- The dev stack runs two historians: Core and the Mustry TimescaleDB historian,
  each with its own configuration.
- UI/UX is reviewed by two independent reviewers until both score it 9/10.

## Conventions

- Follow `mustry-perspective-component-module` for the component toolchain
  (React class components, strict TypeScript, Webpack, Jest, Playwright,
  props schema in `common/src/main/resources/*.props.json`, component id in
  four places) and for its `ops/` scripts and release workflow.
- Gateway config page: the platform renders native pages only for its own
  categories, so a small hand-written SystemJS page (no build) puts the
  platform's components from `@inductiveautomation/ignition-gateway-lib` on the
  configuration resource type, as IA's modules do for theirs (Alarm Rosters):
  `PageHeader`, `Content`, `ResourceModeDataGrid` (list, row menu, create
  wizard, edit drawer, all through `/data/api/v1/resources`) and
  `GeneratedForm`. It draws nothing itself. The form's fields come from the
  annotations on `ChartConfiguration` (`@FormCategory`, `@Label`, `@FormField`,
  `@Description`, `@DefaultValue`, `@Minimum`, `@Maximum`, `@Pattern`,
  `@ListType`) through `SchemaUtil.fromType`, converted by
  `web/ConfigurationForm`: add a setting there, not in the page. Checks before
  a configuration is stored are validating actions (`ConfigurationRules`), and
  its status is a health check (`ConfigurationStatus`).
  Read `docs/ignition-notes.md` in `Mustry-Solutions/ignition-modules`
  (PR #11) before writing gateway code.
- Credentials are Ignition secrets only. Failures are visible. A fresh install
  is quiet. The module never contacts Mustry. An upgrade never loses saved
  charts or configuration.
- Never edit or reformat `license.html` once it exists: Ignition remembers
  EULA acceptance by its checksum.
- Module version in `module.xml` is a plain `x.y.z`.
- Local dev gateway in Docker on host port **9188** (Postgres with TimescaleDB
  on **5437**; the Mustry TimescaleDB historian from `../timescaledb-historian-module`).
  Ports 8088, 8090, 9088, 9488, 9788, 5433, 5435 and 9464 belong to other
  Mustry stacks.
- Commits follow Conventional Commits. After the initial build, changes reach
  `main` through pull requests.
- For PowerChart Ultra, follow your pull requests through review and CI and
  merge them yourself once required checks pass and review findings are
  resolved. Do not leave the merge to the user. Publishing a release is a
  separate action.
- Agent instructions live in this file only; never add `CLAUDE.md`.
- Never use em dashes or en dashes in prose.
- The manual in `docs/manual/` holds the full documentation; the README is a short overview that
  links to it. Document a feature in the manual's page for it, not in the README.
  mustry-docs-kit builds the pages into the site and the release's PDF (see its README for page
  rules). `docs/manual/generate.mjs` writes the changelog, the props tables and the configuration
  page from the code before each build. `cd docs/manual && npm ci && npm run build -- --pdf` builds
  both and checks every link. The site is published from release tags only.

## Build, test and dev loop

```bash
./gradlew build          # .modl + Java unit tests (H2, SQLite) + Jest (web/)
cd web && npm test && npx tsc --noEmit
ops/setup.sh             # fresh stack, unattended: gateway :9188, PostgreSQL :5437, demo data
ops/deploy.sh            # rebuild, restart the gateway (also re-reads sample/project)
ops/e2e.sh [--fresh|--no-deploy] [playwright args]   # Playwright suite (e2e/)
# Another 8.3 release beside the dev stack: its own container names, volumes and ports.
PCU_STACK=pcu830 COMPOSE_PROJECT_NAME=pcu830 IGNITION_VERSION=8.3.0 \
  GATEWAY_HTTP_PORT=9830 DB_PORT=5830 ops/e2e.sh --fresh
# The Ignition 2027 beta beside it (gateway :9227, PostgreSQL :5427, ops/modules-2027/, JDK 25,
# no TimescaleDB historian unless TSDB_MODL names its unsigned 2027 .modl): source the env file,
# then any ops/ script.
source ops/ignition-2027.env && ops/e2e.sh --fresh
source ops/ignition-2027.env && TSDB_MODL=/path/to/its-2027.unsigned.modl PCU_TIMESCALE=required ops/e2e.sh --fresh
```

A git worktree gets its own stack: `ops/worktree-stack.sh prepare` (T3 Code runs it for a new
thread, `t3.json`) writes its `.env.local` with a stack name and free ports (gateway 19189 and up,
PostgreSQL 15438 and up; the file says which), and `ops/worktree-stack.sh remove` takes that stack
down with its volumes. Remove it before the worktree goes.

JDK 17: `ops/lib.sh` uses `JAVA_HOME`, the macOS Temurin install or
`~/.local/jdks/jdk-17*`, and gives Gradle every `~/.local/jdks/jdk-*` as a toolchain
(JDK 25 for the 2027 build). Demo users `alice`, `bob`, `carol` (password
`Trend-Demo-2026`), gateway admin `admin` / `password`. Sample project files are
read at gateway start; regenerate views with `python3 sample/tools/gen_views.py`.
Never call a change done on a green build alone: deploy it and look at it in a
Perspective session.

## Architecture

- `common`: module constants and the component descriptor
  (`PowerChartUltraModule`, component id `mustrysolutions.powerchartultra.chart`,
  also in `web/typescript/component/PowerChartUltra.tsx`), props schema
  `common/src/main/resources/powerchartultra.props.json`, and the props a component starts with
  when dropped on a view (`ComponentDefaults`: the schema's defaults with the built-in quick
  ranges of `common/src/main/resources/powerchartultra.quickranges.json` written out, the same
  file the browser's quick ranges are tested against).
- `gateway`, one line per class; the packages depend one way (`tags` on nothing of ours, `charts`
  on `tags`, `history` on `tags`, `overlays` on `history` and `charts`):
  - `Errors`: what the browser is told of a failure (the module's own refusals as `Errors.Told`,
    `Errors.Invalid` for a request that is not valid, `Errors.Refused` on security grounds, `Errors.Undecided` when a tag's provider could not say; any
    other failure's own text, a platform's `IllegalArgumentException` and `SecurityException` too,
    in the gateway log under a reference).
  - `Committed`: a write's answer once it was made (its acknowledgement, recorded the moment it
    committed), sent as it is; a read's answer is protected data instead (see the protocol).
  - `Json`: lenient readers of request payloads (a field missing or of another type reads as the
    default).
  - `PowerChartUltraGatewayHook`: registers the configuration resource type (`setup`), the gateway
    page and its routes, the components and the delegate; the thread pools (`requests` 8 threads,
    `work` 8, each with a queue of 2,000; `queries` 8 plus `QueryThreads.MAX_SPARE` spare, a queue
    of 10,000; `lookups` 2, a queue of 100, for user source role lookups; `counting`
    `ChartViews.THREADS` (4), a queue of `ChartViews.MAX_WAITING`, for the opens counted, one count of
    a database at a time; `usage` `UsageThreads.THREADS` (2), a queue of `UsageThreads.QUEUE` (16), for the
    lists' open counts), the one `scheduler`
    (a timer cancelled leaves it at once; live batches, history reads and work answered at their deadline, and every 5 s
    `QueryThreads.check` and both read queues' `tick`) and the two `ReadQueue.Sessions` (reads on `queries`, work on `work`), handed
    to each chart in `Services`, with the one `ChartViews`; `shutdown` lets `ChartViews` drain its
    counts and the query threads drain 5 s before it stops them all.
  - `config/`:
    - `Configurations`: named configurations (NamedResourceHandler, changes apply at once), what
      runs for each (`apply`, `Active`, built again unless its name, settings and key are the same,
      a rename in other letters too, `sameAsBuilt`; every later swap of one through `replace`, on the monitor
      `apply` holds), the database checks of the status and Test Connection
      (`Probes`), each kept only for the very configuration it checked while that one still runs,
      and the status (favourites or an opens table that could not be made fault it, `tablesResult`,
      `runningStatus`); what a chart is told of its read policy (`Active.readRevision`) and whether
      it is told the same of two (`Active.sameForCharts`); a configuration kept from saving by a
      table another keeps runs on while its rebuilt copy's tables are checked (`afterCheck`).
      `ConfigurationChanges`: the charts that follow a configuration by name, told once what runs
      under it was replaced by one they are told something else of (`configChanged`).
    - `TableOwnership`: chart table ownership from every configuration record, disabled ones too,
      by the owner's key, a table passed on only once its owner verifiably left it (`keepsTable`);
      every claim read through `TableClaims.upgradedClaim` (the owner table's columns added, the
      owner's key recorded on a claim from before keys only by the exact name it records, which
      no other record shares but for case, `TableOwners.names`), for a running store, a disabled
      configuration (`recordKeys`) and a rename alike (`renameProblem`, over every record as
      stored then and with the new name, by the owner row read again then on its own connection,
      `TableClaims.standing`, never by what a check found before: refused while its table cannot be
      brought up to date or keyed, while its name is shared but for case, or while the claim has it
      only in other letters, unless the rename gives it back that name); a key noted as recorded
      only once the owner row a store's check read holds it (`recorded`), which spares only
      `recordKeys` a read.
    - `Rewrites`: the module's own changes to stored configurations, each written onto the latest
      revision only (`rewrite`): a key given once to a record without one (`giveKeys`), the
      description move on upgrade (`legacyDescription`), Switch Chart Storage cleared.
    - `Inventory`: one snapshot of every record, with the update over it, from which the running
      configurations, the names shared but for case, the copies (records of one key) and the
      owners are decided (an owner that cannot be read, whose name is shared but for case or whose
      key two records have keeps its table); a configuration's key is its resource's `uuid` (`key`).
    - The resource type with its route delegate, status delegate and validating actions (a rename
      asks `TableOwnership`); text lists.
    - `SchemaSetup`: the tables created or their missing columns added through `DBTableSchema`,
      one `ALTER TABLE` per column (`install`: its own update puts them all in one, which SQLite
      refuses), what is there read by `TableClaims.columnsOf`, never `refreshTableState`, the names in
      the case the database keeps unquoted ones.
    - `LimitAdapter`: a configuration's limit read from a number or text (empty: no limit), always
      written as a number or null. `TextListAdapter`: a list read from an array or from text with
      one entry per line, always written as an array.
  - `charts/`:
    - `ChartStore`: the saved-chart store, with favourites; the chart list's candidates only (not
      private, the user's own (an empty owner source or NULL for a user of no identity provider
      name, as the stars); an admin all), in pages newest first (`candidates`, `After`), checked
      exactly in `ChartService`; the rows of given charts (`charts`); the star counts of given
      charts only (`starCounts`); the side tables (favourites, opens) made at the store's first check of
      its tables and one that could not be made tried again a minute later (`SideTable`, `checkAgain`);
      a unique key index where the translator makes no primary key (SQLite, DB2; `keyIndex`, existing
      tables too, a star stored twice kept once first, `oneRowPerStar`); the widths of its text columns
      read at that check, a write that would not fit refused with why (`textWidths`, `fits`, `Width`: in
      bytes where the database counts them); the index by deletion (`deletedIndex`, never added to an
      existing SQLite table); the recently deleted pages and restore
      (`deleted`, `restore`; a delete keeps the whole row and who deleted it, `markDeleted`,
      `deleterKey`); a request's remaining time as its statements' timeout where it has one (`IntSupplier
      timeoutS` overloads, the claim's statements too; a clean-up's, `CleanUpTime`, never sets tables up:
      on tables not known to be ready it is refused `busy`, `CHECKING`, and starts their check on the usage
      threads in its database's turn, as its one read there (`UsageThreads.whenFree`), once, under the store's lock,
      with the usual timeouts, `readyFor`, `checkSoon`; meanwhile the lists' counts and a chart's weeks of that store
      are refused at once as busy while its tables are not known to be ready, `notBeingChecked`, never waiting
      for its lock); each write's `made`
      run the moment its statement succeeded, a failure closing it then logged, never thrown (`Writing`).
    - `ChartOpens` (package-private, through `ChartService` and `ChartViews`): the opens table, SQL only:
      a count per chart, UTC day and viewer (`countOpen`; a daily one writes nothing when the viewer's row
      of that day is there, `hasRow`); the counting start marker (`COUNTING_SINCE`, never later than an
      open counted, read fresh by every request that tells or decides on it, `startOn`, `freshMarkers`,
      `Read`, `StartUnknown`) holding the table's random id (`giveId`, `tableIdentity`), by which opens are
      counted and lost (`tableOn`, read in `TABLE_ON_TIMEOUT_S` on the chart's own connection, `Moved`);
      the opens lost in two marker rows (`Lost`, `keepLost`); the list's counts (`openCounts`), a chart's
      weeks (`weeklyOpens`), the clean-up's reads (`unused`, `openedSince`); its indexes (`made`,
      `ensureIndex`) and daily prune (`pruneOldestDay`); its database lane (`countingLane`: before its database
      was reached, the gateway connection's name, so the stores of one connection share a turn).
    - `OpenLedger` (package-private, `ChartViews`' own): in memory, by table id: the opens lost (91 days,
      `MAX_TABLES`) and the counts still waiting (`listedAt`, `waitingCharts`, `waiting`), which the
      clean-up list and delete read. A restart forgets those not yet in the markers.
    - `DatabaseLane` (package-private): which database a connection is on, for fairness only, as a
      SHA-256 of its URL in one form (`normalUrl`, `descriptor`: hosts, ports and database, never a user,
      password or option). No URL is kept past the read or logged.
    - `TableIndexes` (package-private): whether a table has an index (`has`, `oracleIndex`) or a primary
      key (`hasPrimaryKey`), names compared as the database compares them (`TableClaims.sameName`,
      `resolvesNames`), and one made with plain SQL (`ensure`, `ensureKey` unique; 10 s, on PostgreSQL a
      2 s lock timeout).
    - `TableClaims`: the chart table's owner row, with an id new for every claim and the owner's
      key (`claimOf`, `ownClaim`: its key, else from before keys its name; `upgradedClaim`, the one
      way to a claim; `claim`, made by a store on every use, a claim from before keys changed only
      by its owner by `Names`; `Owned`; `exists` and `columnsOf`, a table and its columns by its exact
      name (escaped, each row compared), `placeOf`: only in the connection's own schema where it names one
      (also one empty or not listed), else in its catalog, never outside a catalog it names (MySQL's
      database), the whole database only where it names neither (SQLite), a row taken only with the
      connection's own catalog and schema where it names them;
      `eachColumn`, the column rows of exactly that place (its schema escaped, each row's catalog,
      schema and table compared), which `ChartStore.widths` reads too; `sameName`: ignoring case on
      SQLite and SQL Server, whatever SQL Server's driver says; `standing`, what the owner row as stored says of a configuration: its key, its exact
      name, its name in other letters, or not its own); `TableOwnership` decides.
    - `ChartService`: the service, the one boundary to the chart table (see the protocol); one rule of
      the restore days for restore and stars (`restorable`); the clean-up's reads on the usage threads in
      their database's turn (`inUsageTurn`; a busy delete `Code.BUSY`, `DELETE_BUSY`), every clean-up
      statement given what is left of its request (`secondsLeft`, `cleanUpLeft`, with the usage threads a check of
      tables not ready runs on in its database's turn).
    - `ChartList`: the chart list's reads for `ChartService.listing`: the candidate scan, the second
      read of the charts saved meanwhile (`Meanwhile`), the counting start and open counts on the usage
      threads within `USAGE_BUDGET_MS` (else `usageProblem`: `OVER_BUDGET`, `COUNTS_BUSY`,
      `START_UNKNOWN`) and the statement budget (`Statements`, the list's `ChartService.Scan` asked
      before every statement but the first).
    - `ChartTags`: a chart's tags (`MAX_TAGS` 10 of `MAX_TAG` 40 characters, one per spelling ignoring
      case, white space squeezed, `squeeze`), a chart from before tags its folder as one (`of`,
      `fromFolder`), cleaned by the configuration's `Policy` (`clean`, `MAX_ASKED`, `MAX_OFFERED`).
    - `ChartUsage`: open counts in UTC days and weeks from Monday (`KEEP_DAYS` 400, `RECENT_DAYS` 30,
      `WEEKS` 26) and their records; when a chart is unused (`unusedSince`, 90 days) and from when the
      clean-up is offered (`unusedFrom`, 30 days of counting); `RESTORE_DAYS` 30.
    - `UsageThreads`: the hook's threads for the lists' counts, a chart's weeks and the clean-up, one read
      of a database at a time (`submit`, `busy`), every read through `inTurn` (budget, caller's wait and
      check under one lock), a store's check of its tables a clean-up started one more read of its database,
      waiting for its turn and holding it (`whenFree`, `free`), so one slow chart database holds one of these
      threads at most; the clean-up asks again `CLEAN_UP_WAITS` times; `HERE` for tests.
    - `ChartViews`: the opens of saved charts over the gateway, counted once their answer went, on the
      `counting` threads, a queue per database taking turns (`MAX_WAITING_PER_DATABASE`, `MAX_WAITING`),
      once per person and chart a UTC minute (`SAME_OPEN_MS`, `firstInMinute`), a daily open (the browser's
      hourly one of a chart left on screen) once per viewer, chart and UTC day by this gateway's clock
      (`firstDaily`, `dailyKey`, at most `MAX_REMEMBERED`, then the opens table decides); a viewer a
      keyed code, all anonymous sessions one (`viewerOf`, `ANONYMOUS`); an open not counted remembered as
      lost (`Count.drop`, `OpenLedger`); a table's upkeep (indexes, check again, daily prune) a turn of its
      own (`Upkeep`). Its key is this gateway's own: a redundant pair's backup counts a person as another
      viewer after a failover. A listed chart's owner as a code under the same key, of the viewer and the
      owner (`personKey`): the same over restarts, another for each viewer, never a name.
    - `KeyedHash`: an HMAC-SHA-256: the viewers' key made once at random in
      `data/config/local/<module id>/viewer-key`, readable by its owner only (`fromFile`,
      `createOwnerOnly`, `tighten`), never in a chart database; the owner keys' made each run (`random`).
    - `ChartPermissions`: the pure part (who may save, share, edit, note, see a deleted chart and
      restore it; the tags offered), unit tested.
    - `ChartStateRules`: what a stored chart state may hold.
    - `SavedChartRequests`: the `charts.*` requests and their answers (summary, full chart, stars;
      the roles a chart is shared with only to who may change it, `summary`;
      a list of at most `MAX_LISTED` charts, 5,000, the newest, `truncated: true` when there are more,
      with tags, owner key, `personKey` (the list's and the favourites' charts, `person`) and opens; `unused`, `usage`, `deleted`, `restore`; an open with `shown`
      counted once its answer went, `Read.shown`, answered as any open whether it counted or not;
      reads and writes apart: a read's answer put together right before it is sent, `Read.send`; a
      write's acknowledgement recorded the moment its statement commits, before the reads that
      complete its answer, which falls back to it whatever fails, `Made.send`, a chart the grant no
      longer shows told by its id alone, `{chart: {id, hidden: true}}`, `hidden`).
    - `ShareRoles`: the roles to share with, looked up on the lookup threads and waited for
      `LOOKUP_MS` (10 s) at most (`within`).
    - `ChartUser`: the session's user as the gateway sees it, never from what the browser sends;
      an empty identity provider name and a NULL one (as Oracle stores it) are one owner (`owns`).
    - `Visibility`: who may open a saved chart besides its owner and the admin role (private,
      everyone, roles), an unknown stored value read as private.
    - `ChartRecord`: a saved chart as stored (its owner's name cut to its column, an identity too
      long for one refused, `ChartService.ownerName`, `storable`). `ReadStatus`: what opening a saved chart came to,
      none but OK with its title or state. `ChartException`: a refused or failed chart action with
      its code.
    - `StoreSchema`: the module's tables and their columns, only ever added to, the table names in
      lower case (as they are created, so a prefix with capitals works where names compare with case),
      and the index names (`viewIndex`, `dayIndex`, `deletedIndex`, `keyIndex`), each within
      `MAX_NAME_BYTES` (30, old Oracle) with the longest prefix (`names`).
      `TablePrefix`: a table prefix checked against its strict pattern before any SQL is built.
  - `history/`:
    - `HistoryService`: history reads through `TagHistoryManager` and the quiet writer they share
      (`Writer`), the time its platform reads took summed (`queryMs`); a line's slices its aggregates leave unsure told by their stored values within a
      budget (`settle`); a line's reads (`read`): on a historian of a known type, a pen likely to have
      more points than it may draw raw (a guess by its store rate, or the browser's `wasAggregated`, `likelyMore`, which changes
      the reads made, never what is drawn) read aggregated with no count first, its slices' counts
      deciding (`WideWriter.Counts`: more than two over the raw points allowed inside the range
      keeps it, as a raw read takes up to two more when the count fails; fewer than allowed over
      every slice, each with a usable count and a row (`planned`; on a historian that
      `omitsEmptySlices`, no row is an empty slice), reads it raw; a value stored at
      the end itself is in one and not the other; else, or when the read failed, it is counted and
      read as any other; what only an aggregated line reads, its unsure slices told, only once it
      is kept: `readWide`, `refined`), any other counted first; a raw read takes the minute before
      its range with it (or as long as the range when shorter, at least a second, `nearBefore`; a historian of no
      known type, or one that gives bounding values, reads the range alone, as before) for the
      value before it, and what the historian
      holds up to its end within a year, the latest whatever the rows' order (on a historian of no
      known type read by `lastBefore` before the data, as before, its edges' rows not known to be stored), as `lastBefore` finds it
      (`readRaw`, `NEAR_MS`, the range read alone, as before, when that time would not read; the bounding value the range read alone had takes its place within the
      limit and in the series, each one, also when it comes after the range's rows, `TallWriter`,
      `withBounds`: a value before the read, the nearer value of the time before the range after them; a historian that gives them,
      `HistorianType.givesBoundingValues`, reads the range alone); the last value
      before a range by the historian's type (`lastBefore`: the nearest minute read raw at once on a historian of a known type, a
      window with no Count row, or only rows of no value, on a historian that `omitsEmptySlices`
      holds nothing, read no further; each wider window counted through its last millisecond, `lastIn`);
      a wide read of several aggregates, for lines and bars alike, made as one read, or on a gateway
      that orders their columns its own way (before 8.3.3 or a version not read,
      `aggregatesApart(Version)`, decided once and logged) one read per aggregate joined by time,
      the Count last and a time without a Count row left out (`runAggregates`); there, and where the
      historian gives a null share marked bad (2027), an empty slice without a share of good after one
      that was not empty has what was held through it read
      from the end of the slice before in growing parts, newest slices first, at most
      `SETTLE_READS`, a failed read leaving the line as it is (`held`), within the stored values
      `settle` leaves of `SETTLE_LIMIT` (`RowBudget`).
    - `Series`: one pen's points, columnar as they go to the browser, with their qualities (good,
      uncertain, bad, gap); a text value past `MAX_CHART_TEXT` (256) cut with its length and CRC-32
      (`chartText`) as it enters a chart's series, a history read's, a lane's slices or the live
      buffer (`chartValue`, once: `CutText`), kept whole only in an export's (`Text.WHOLE`).
    - `QuickWriter`: a line's provisional slices (mean, minimum, maximum, the Count only where a
      slice with nothing stored has a row, `HistoryService.quick`), handed over once before the whole
      read of a line read aggregated (`HistoryService.provisional`, `offer`), which answers the same
      without them; on the Core historian their counts decide a line likely aggregated as the wide
      read's would (`quickCounts`), on the TimescaleDB historian such a line has none; made once, a
      failed one not again (`quickTried`); never for a raw, discrete or unknown historian's read, nor
      where aggregates are read apart, nor with less than `QUICK_TIME_LEFT_MS` (80 s) of the request left (`quickWanted`); the tag refused after them gives the whole read
      up (`HistoryService.Abandoned`, `HistoryRequests.readPen`; a provider that could not say, `Errors.Undecided`,
      only leaves them out).
    - `TallRows`: the tall-row decoding the quiet writers share. `WideWriter`: a line's aggregate
      rows. `SettleWriter`: an unsure slice's stored values. `CountWriter`: a range's Count.
      `SliceCount`: the one reading of a slice's Count (known, empty, unusable: one marked bad or
      uncertain) for all three and `BarReader`.
    - `BarReader`: bar reads over it: the stored values on every historian within one counted
      budget per pen, kept by the rows read too, no historian's count or share of good trusted;
      above it the aggregates marked `qualityMixed`, a period lacking an aggregate, with a zero
      count beside a number or with a planned slice the historian gave no row for (unless it
      `omitsEmptySlices`; a slice starting after now is not missed) left out as `incomplete`
      (every period left out: the empty `incomplete` answer; "gives no sums" only when no row of
      a read that succeeded held a count or an aggregate, `SliceWriter.supported`).
    - `HistorianType`: the one home of what is known of a historian's aggregates by its type: the
      scale of its share of good and when it falls short of the whole, by sample or past the
      rounding of a share weighed by time (`shareFallsShort`, `ROUNDING_MS`); whether its Count counts every sample, so that a zero count is
      an empty slice and Sum over Count a mean (the Core historian's), else a zero count beside a
      number is values the Count left out, which a line tells by their stored values and an
      average takes from the historian's own average of a period read as one slice; and the
      slices its aggregates fit (its rollups, or slices on their own grid since 1970), so it plans
      every aggregate read's slices, a line's on that grid with whole edge slices (`lineSlices`;
      one of a fifth of the finest rollup or longer, a minute, made a whole rollup, `ROLLUP_FROM`)
      and bars' (`periodSlices`); whether it leaves a slice with nothing stored out
      (`omitsEmptySlices`, the TimescaleDB historian's), so that no Count row is an empty range; and
      whether a raw read gives the last value before its start as a bounding value
      (`givesBoundingValues`, the TimescaleDB historian's; the Core historian's gives none).
    - `AggregatingHistorian` (tests): answers as the TimescaleDB and the Core historian do, for
      line and bar tests alike.
    - `Buckets`: the bucket fallback. `Gaps`: gap points. `Periods`, `PeriodBars`: bar periods
      (days, weeks and months counted on their dates before each becomes an instant, `nextDate`) and
      values (a count counts text too; the other values take numbers).
    - `ReadAuthorization`: what a chart may read, one rule for history, bars, export pages, notes,
      alarms and live: the read rules and the checks before a read (`checkRange`: also within the
      times any chart shows, `EARLIEST`, `LATEST`, `MAX_SPAN` as in `timeModel.ts`; `allowedTag`, `allowedTags`),
      a tag permission result paired with the levels it was read under (`Pass`, `Allowed`), the
      tags read again right before anything goes out in one bounded pass under the session's
      levels then (`recheck`, waited for by no thread; on a read's own thread `afterRead`), then
      the configuration and session checked against it, reading nothing (`stillAllowed`).
    - `HistoryRequests`: a history or bars request from arrival to answer with its deadline and
      checks (a bars answer's pens read again in one pass once all are in, by the request's own
      deadline, its data a timeout when that pass cannot end by then), any other read on the
      queue (`queued`) and a note write (`written`: its `Committed` once made, at its deadline or
      a later failure too; one started and not known to be made times out saying that it may still
      be, `OverlayRequests.MAY_BE_DONE`); each pen's series and bars say how long its historian
      reads took (`queryMs`, `HistoryService.queryMs`: from each platform read's start until the
      historian has ended it, its last row and its end both, not its place on the query threads, the
      tag reads or the work on the rows after them).
    - `ReadQueue`: each session's share of the query threads (`READS_RUNNING`, 6 of 8) with its
      bounded wait, and of the work threads for saved charts, browse, search and tag info
      (`RUNNING`, 3), each place given back once at
      its read's end or deadline (a chart that shuts down purges
      what it left waiting, `Sessions.release`; the queue stays the session's while any of its
      places is taken, so a new chart of the session shares that allowance).
    - `QueryThreads`: the platform reads on the query threads by historian, with spare threads for
      reads held past their deadline.
    - `ExportPager`: export paging, with what only an export reads: a page's end by counts and by
      its values' text (`PAGE_BYTES`, `textSize`), each value charged before it is kept, the first
      page's earlier value too (a first page whose next point does not fit beside it carries that
      value alone), a value longer than a page refused naming the range (`ExportWriter.tooLarge`),
      its raw rows and the next window; an export's points and value text within `MAX_READ` and
      `MAX_BYTES`, charged before a page's answer is built.
    - `LiveFeed`: the live feed, each batch's tags read again under the session's levels before it
      goes out (dropped when the session's levels changed since), one check at a time, waited for
      by no thread; once its values are put together, the request that set the pens asked again,
      reading nothing (`Grant`: its selection, configuration and user).
  - `tags/`:
    - `PathRules`: path rules (no `*`, `?` or `%` in a folder or tag name, `BAD_PART`), and whether
      the tag browser and search leave out tags without history (`hidesTagsWithoutHistory`, what
      they list only; `TagInfoReader.History.listedBy`), the configuration's unless the chart's
      `hideTagsWithoutHistory` prop says otherwise, either way (`hidingTagsWithoutHistory`, which
      `TagRequests.browse` and `search` apply to the rules each time they ask for them).
    - `TagRequests`: browse, search with its deadline and tag info with the limits merge (a tag's
      historian there read from the tag now, `TagInfoReader.histories`, never the cache; the final
      permission pass of what browse and search collected, `stillReadable`).
    - `TagBrowser`: what browse and search collect.
    - `TagInfoReader`: tag info, capped caches, read as the gateway; every read of a tag info
      request (info, history settings, limits and their alarms) waits until its deadline at most;
      a history read's check of a tag's historian (`historyProvider`) an `Errors.Undecided` when its
      provider could not answer (`TagAccess.unanswered`, `historianUndecided`), never an empty name; of
      several tags (`historyProviders`) null for such a one, which `ReadAuthorization` refuses so too.
    - `TagInfo`: what the chart shows of a tag (names, unit, format, data type, history, range,
      limits once read). `TagLimits`: a tag's limits. `StoreRate`: how often a tag stores at most.
    - `TagAccess`: whether the session may read a tag by its own read permissions, granted only
      when the tag's provider answered its name (`PROBE`) under the session's levels (`refusalOf`:
      Good allows, `Bad_AccessDenied` and `Bad_Unauthorized` refuse, as they stop a live value,
      `denied`, `Bad_NotFound` is no refusal, anything else refuses with why, `undecided`), and the lower-case tag key of the tag reads' answers (`key`).
  - `overlays/`:
    - `OverlayRequests`: notes reads and writes and alarms reads.
    - `AlarmOverlay`: the alarm journal overlay's platform reads (journal, status, an event by
      its id) and its answer.
    - `AlarmPeriods`: what it reads of the journal and the periods it makes, no platform call
      (`Journal`, `Status`, `Clears`): the range and its week before in windows of bounded time
      newest first, 50,000 rows kept at most (`windows`), then the later clears of the events left
      open, by event id or in windows earliest first (`clearsAfter`), the deadline checked before
      each read; one rule for an activation not read (`byEvent`).
    - `HistorianNotes`: notes as historian annotations
      (`TagHistoryManager.queryAnnotations`/`storeAnnotations`, lists only, no paging in 8.3.6),
      their writes: a new note (`add`), a changed note stored as an update of its id
      when only its text or type changed, else under a new id with the old one removed (`change`),
      a removal (`delete`); a change and a removal in the note's turn (`NoteMoves`), where a move
      asked again takes the replacement `NoteMoves` recorded before anything is read (also once the
      historian no longer lists the note it moved) and removes the note it moved only while its
      historian lists that replacement still, read again in the turns of both (else the note is
      kept, `KEPT`), any other reads its note again and is refused
      as gone, `GONE`, when the gateway took it away, or `NOT_THERE`; then each write (an add, a
      change, a move's two, a removal) in one order (`written`): its place on the query threads by
      its tag's historian (with none named, read from the tag), the tag's permissions and historian
      read again, `Recheck`, then the grant and the deadline with nothing read in between, `Guard`; a refusal or failure of a move's removal
      an `incomplete` success with the new id, logged under a reference; the new id told once
      stored, `stored`; a note at the new times with the same type and text is never taken for the
      replacement.
    - `NoteReads`: the read side of the notes, no write, no lock: each tag read in windows newest
      first sized to what they hold (`nextWindow`; the first a day, or the whole range when
      shorter), a note in two windows kept once, a tag's older windows left unread once none could
      be kept, the read stopped at `READ_BUDGET` notes handed over; the notes of the focus (the
      range on screen) read first with the whole allowance, the margin only filling what they
      leave (`Reading`); each note's text sent at most `HistorianNotes.MAX_TEXT` characters,
      `cut: true` when longer (`shownText`), its id null without a storage id, and the answer's
      note text within `MAX_ANSWER_TEXT` (2 MB) in UTF-8 bytes, the focus's newest first, a
      margin note only once the whole focus fits (`withinText`).
    - `NoteMoves`: the changes of notes over the gateway, one change or removal at a time per note
      by its storage identity (`key`: the tag's provider path and the note id, the same over every
      configuration and session, no tag read; waited for until the deadline at most), a change also
      in the turn of the note a recorded replacement replaces, a move asked again in its
      replacement's, all taken in one order (`enter`); each move's
      replacement recorded against its note, the time it moved it from and where it moved it
      (times, text, with the replacement's type) and each note a move or a removal took away
      (`gone`), both kept 5 minutes (`RETRY_WINDOW_MS`, at most 10,000 each), also before the
      historian lists either (the Core historian's store and forward); a note removed through the
      gateway is never taken again as a replacement.
  - `perspective/`:
    - `PowerChartDelegate`: the component's gateway end: it holds the session's context (the user
      from the session, the configuration selection from the props in `ConfigSelection`, the
      `hideTagsWithoutHistory` prop in `ListingChoice`, the chart's readers, the `init` answer) and
      routes each request to the classes above; a request before its `onStartup` has made them is
      answered "not started yet". It follows both props for changes made on the gateway only, never
      a browser's write. A saved chart opened for the screen is counted only when the read publisher
      says its answer went out (`Answers.read`, `Reply.ok`), on the UTC day of the time it is put together
      (`ChartViews.opened`, with the browser's `daily`; the gateway alone decides whether a daily open counts), never one of a
      component drawn in the Designer (`inDesigner`: its model's
      class, `DesignerComponentModel`, by name); `init` tells the configuration's `chartTags` and `usersCreateTags`.
    - `WorkRequests`: a request on the session's work queue with its deadline, answered once: by
      its run, or at its deadline with a timeout while the call still runs, its place given back
      then (`Once`); a write recorded as made (`Reply.committed`) is answered by its
      acknowledgement then and on any later failure, one that started but is not known to be made
      says that it may still have been (`SavedChartRequests.MAY_BE_DONE`, a note's
      `OverlayRequests.MAY_BE_DONE`).
    - `Answers`: how answers go out: a read's through the read publisher (`read`, only while the
      component still selects the configuration it arrived under), a write's `Committed` as it is
      (`written`), a failure as the browser is told it (`failed`).
    - `LiveRequests`: a `live` request from arrival to subscription (its permission pass waited for
      by no thread, then the selection, configuration and levels asked again).
    - `PlatformResources`: the platform's historian and identity provider resources as the chart
      reads them (a historian's type kept while its resource is unchanged).
    - `ChartRequest`: what a request keeps across a wait (its selection, identity and deadline).
    - `Authorization`: what a request may do now (see the protocol below), with the checks of each
      object in the classes above (`ReadAuthorization.Access`, `OverlayRequests.Access`,
      `SavedChartRequests.Authority`, `TagRequests.Rules`, `ChartService`, `PathRules`).
  - `web/`: `ConfigurationForm`, `ConfigRoutes` (the form and Test Connection) and
    `resources/mounted/configurations-page.js`: the gateway page (Services > PowerChart Ultra,
    `/app/services/powerchart-ultra`).
- `designer`: the Designer hook, which registers the components in the Designer's palette.
- `web/typescript/chart/`: chart logic, all Jest tested, one module per line:
  - `state.ts`: state, with the cut of a chart to the pen limit (`withinPenLimit`), pen ids only
    of the form `newPenId` makes (`PEN_ID`: another gets a new id, its calculations following
    it, so no `__proto__` keys a record), chart note
    ids of their own form, used once (`newNoteId`), the chart's own notes at most `MAX_NOTES` (500)
    where they are added and saved (`noteLimitRefusal`, `notesRefusal`), never cut on open below
    `MAX_OPEN_NOTES` (5,000, more than a stored chart holds) and said (`notesNotice`), a tag path as the gateway's `PathRules`
    reads it, held so from where a chart state is built (`tagPath`), a pen of the view's
    `initial.pens` by the same rules as a state's pens (`viewPen`: text only as text, a colour only
    in a colour's form), a pen's line width and dash as kept (`penLine`, `LINE_WIDTHS`, `PEN_DASHES`;
    unset, the dash of `penDash`), and the one rule of a
    comparison's offset for the editor, a binding and a link (`compareShiftOk`: a second to a
    century); what a chart opens with is what the editor may set (`MAX_PLOTS` plots set by hand,
    pens keeping any plot number a chart was given, `MAX_PLOT_NUMBER`; state colours of states up
    to `MAX_STATE_KEY` characters, the longest text a chart keeps, at most `MAX_STATE_COLORS` per
    pen; `MAX_AXIS_SCALES` manual scales).
  - `urlState.ts`: URL state (the state the address and a copied link keep, by one rule,
    `keptState`, pinned x-traces and range brushes counted though they never mark a chart Changed,
    `sameInAddress`;
    an entry with a saved chart's id beside it, or an unsaved chart's marked `new`, `encodeEntry`,
    `decodeEntry`).
  - `timeModel.ts`: the time model, with a fixed range's final read after its end
    (`finalReadDue`), a view's empty chart as of the time the chart on screen was made from it,
    for the address (`viewBlank`), a chart snapshot as it opens under the configuration now
    (`adaptChart`: its pen limit and maximum range, its range worked out now, for Open, Revert,
    the view's chart and links, the snapshot left as it is), and a range as the zoom history
    keeps it and a sync group shares it, with its expression and that expression's zone
    (`KeptRange`), brought back by Back and Reset as it is now (`restore`); every range within
    the times any chart shows, whatever its configuration (`inTime`: from 1 February 1970 UTC,
    `EARLIEST`, to the year 9999, at most 100 years, `MAX_SPAN`).
  - `timeRange.ts`, `rangePicker.ts`: the time picker's expressions and quick ranges (a time no
    Date holds or a day the calendar has not is no time; a fixed Time Range value is the instants
    it was written with, `fixedBound`; a day, week, month or year starts when its first day starts,
    `format.startOfDay`, and a To rounded up moves the date on first, `startOf` with `next`; an
    hour, minute or second starts its wall time's own remainder before the instant, where that
    wall time happens twice too; an
    absolute edge kept with a relative one is kept as typed only in the form a link keeps,
    `KEPT_ABSOLUTE`, else as the instant it read as; what a Time Range writes for its bindings,
    `valueText`: a live span to the second, fixed edges to the millisecond in the form a link keeps).
  - `aggregation.ts`: aggregation sizing.
  - `series.ts`: series and live appends, the flags for incomplete counts kept through
    `sliceData` and `sliceBracketed` by `sliceRows`, a text value cut for the chart by the gateway's
    rule (`chartText`, `MAX_CHART_TEXT`, as `Series.chartText`), and what a pen holds as its own
    under provisional slices drawn over it (`settled`; `settledAll`, the one boundary: the component's
    `penData` is made from it, so nothing that says or works out a value sees the slices), the slices apart
    (`previews`), which only the drawing takes, as `RenderPen.preview` (`options.ts`).
  - `boundPens.ts`: bound pens (their rows as bound for an export, gap points and cut text for the chart;
    numeric times in epoch milliseconds, row times in seconds only with `timeUnit: "s"`, never
    guessed; time text only a number or ISO 8601, `format.ISO_TIME`, without a zone in the
    browser's, anything else no time; the range a
    binding gives for its rows, `coverOf`: none only when it has neither a `start` nor an `end`
    field, else (null too) a range or why it is none, `coverProblem`, which covers nothing; rows an
    export takes only when that range is exactly the one asked, `boundAnswers`; a dataset as
    Perspective hands it, one object per row keyed by its column names, columns of other names
    taken in their order, `columnsOf`, a row that is not a list unreadable; a quality as text read
    as its code or boolean) and a
    binding's annotations (`parseAnnotations`).
  - `expr.ts`: the expression language of calculated pens and conditions (Ignition's operators
    and logic and math functions, `FUNCTIONS`, with trend functions of our own: `derivative`,
    `delta`, `previous`, `movingAvg`), its inputs named in braces; over aggregated data each
    slice's lowest and highest value carried through as a band (interval arithmetic); a reference
    renamed in the text (`renameReference`, never inside a text in quotes) and the unit a result has (`exprUnit`); the functions
    of charts saved before it (`offset`, `scale`, `sum`, `avg`) read as their operators
    (`EARLIER`).
  - `calc.ts`: which pens are calculated pens and conditions (`derived`), their inputs
    (`inputIds`), a cycle refused (`wouldCycle`), and the pens a chart needs
    (`calc.penDependencies`, for exports without the pens a level follows, and `calc.penReads`, its split
    into history and bar reads; a hidden input still read).
  - `conditions.ts`: a condition's result as periods (capsules: a minimum duration and bridged
    gaps; over aggregated data a slice wholly true, wholly false, or holding an edge; the last one
    open on a live chart, else `after`, unless a row at its end turns it false, a good value, never a bad one or a gap; one that meets a time of no value `unsure`, never pinned as a reference, `capsulesOf`), and the capsules a view picks (the last N or those ticked,
    at most `MAX_PICKED`, 20, `pickedCapsules`).
  - `timeScale.ts`: the x of a view of a condition's capsules: Chain View's (`chainScale`, the
    capsules end to end from the first one's start, each cut a small share of the closed capsules'
    time, `CUT_SHARE`, so the plot's width moves none and an open one growing moves them only as the
    capsules' time doubles) and Capsule Time's (`sinceScale`, from the newest one's
    start), a time to x and back (`toX`, `toTime`, near a cut the edge asked for, `timeNear`,
    `xNear`), its ticks with each capsule's start in full (`scaleTicks`) and the x-trace's time
    (`scaleTimeText`).
  - `viewProp.ts`: the `view` prop (`viewPropOf`, read leniently) put on a chart (`withViewProp`: its
    condition by name or id ignoring case, else added from its definition with its inputs' tags, hidden
    where the chart has none, of two names for one tag the shorter kept; its periods picked by their middles, the range covering them with
    `PERIODS_MARGIN`, not live; its references), on the view's own chart and on each change of its text
    (`viewPropKey`, `PowerChartUltra.applyViewProp`), a condition it names and the chart has not said why, as it
    starts too (`PowerChartUltra.viewProblem`).
  - `viewData.ts`: what a view reads and draws (`viewPlan`: of the capsules it may show, none true
    since before the range, `conditions.viewable`, each closed capsule read as a
    comparison of its own, `source: 'capsule'`, with its range along x and its own width; Capsule
    Time's reference periods (`state.ts` `RefPeriod`, `refsOf`, at most `MAX_REFS`) read the same way,
    `ref: true`, `refKey`, the axis as long as the longest, none longer than the configuration's maximum range,
    `readableRefs`, the periods shown at most `MAX_PICKED` with them, `shownCapsules`, as the Pens tab says; the open
    one the chart's own live data moved onto x), its zoom (`clampWindow`) and Back through its
    zooms on the same axis (`pushZoom`, `popZoom`, `viewAxisKey`), a capsule's part of a pen
    (`clipTo`: a value stored at its very end left out, its last value held on to the end, never
    past what the pen is known to. A linear pen cut short by its binding takes its endpoint and
    quality from `sampleAt` on the original series. That row and one held in from before are
    `drawnOnly` so statistics leave them out), the pens as
    drawn (`viewPens`: Chain View one line through the capsules, broken in each cut and right after where a capsule's part is known to, a straight line drawn on to there, `joinParts`; Capsule Time the
    newest as the line in each pen's own colour and the older ones as solid curves by age, each capsule
    in its colour on every pen, `compare.capsuleColor`: one chosen in the chart's `capsuleColors` by
    its start, found again within its `rough` or after the capsule before it, `chosenColor`, else `CAPSULE_COLORS`, none a pen's; no
    condition row, `row: false`; bars per period none, `periodBars`, a pen's bars on its stored points laid as its line), the Pens tab's capsule colours (`capsuleColorRows`,
    `withCapsuleColor`), the legend head's capsules
    (`headWindows`), and notes, alarms, traces and brushes laid on the scale and back
    (`viewNotes`, `viewAlarms`, `viewTraces`, `viewBrushes`, `brushTimes`, in Capsule Time within the capsule it starts in, a brush's real times
    and length for the brush table, `viewBrushReal`, whose statistics leave Chain View's cuts out,
    `brushStats.SpanOptions.cuts`).
  - `format.ts`: formats (at most 20 decimals, `MAX_DECIMALS`; without a format, four significant
    digits below 1, `autoFormat`), the instant a day starts in a zone
    by Java's rule, as the gateway's `Periods` has it (`startOfDay`), a typed time to the
    millisecond, a field left alone keeping its instant (`inputTime`), and ISO 8601 text as an
    instant for bound pens and `compareTo` (`ISO_TIME`, `isoTime`: an offset in hours alone too,
    as PostgreSQL writes one; `zoned`, as `compareTo` reads it, a date and time without `Z` or an
    offset no time).
  - `names.ts`: pen labels, one rule for every place a pen is named, fitted to a width.
  - `limits.ts`: pen limits (HiHi, Hi, Lo, LoLo) from the tag, the binding or the chart, and how
    they are drawn; a level that follows a pen of the chart (`PenLimits.pens`, `limitPenIds`), its
    values as steps held to the next (`stepsOf`, a bad value or gap none, nothing past `heldUntil` nor, but a bound pen's, past when it was read, a value stored there known there), only of a
    pen of the same unit or one without (`unitsAgree`), laid on as the level
    (`withPenLevels`) and read at a time (`limitAt`, `levelsAt`, `stepTimes`), so the colour beyond it
    (`limitTimePieces`, on time, at most `MAX_TIME_PIECES`, past which the line keeps its colour and its excursions their shading; points and bars each at its own time, `marks.BarRect`, a bar per period at its
    start, each level that follows a pen where it is first known within it, `periodLevels`), the excursions and
    the x-trace take it at each moment; a level from a pen read aggregated is `rough`, its Beyond near only (≈); none
    from a pen whose answer of the read on its way has not come (`PowerChartUltra.withLimitPens`).
  - `compare.ts`: period comparison, the shift of an earlier period on the zone's calendar (an
    earlier bars' quality flags moved with them, `shiftForward`); a capsule's read is a comparison
    with a `range` along x and a `width` of its own (`source: 'capsule'`), on streams `compare0` to
    `compare19` (`HistoryRequests.stream`; bars only on `compare0` to `compare3`); a curve said in the colour it is
    drawn in (`curveColor`: a reference period the pen's own).
  - `timeAxis.ts`: the time axis.
  - `axes.ts`: axes and plot layouts; each manual scale under its plot and unit (`axisKey`; the
    unit alone, as charts kept it before, read where a plot has none of its own, `Axis.scaleKey`),
    set for one axis only (`withAxisScale`), dragged, scrolled or typed (`typedScale`, an end left empty
    kept, ends at least `MIN_SCALE_SPAN` and a billionth of their size apart, `scaleText`); a pen put in a plot by hand, at most `MAX_PLOTS`
    plots unless the chart shows more already, each plot's scales going with it as the plots are
    numbered again (`placePen`, `newPlotRefusal`).
  - `traceLayout.ts`: trace layout (the hover trace short of room between pinned lines reaching
    past them, clear of their values, `placeTraces`).
  - `brushStats.ts`: range brushes (`state.ts` `Brush`, at most `MAX_BRUSHES`, kept from a link by
    `brushesOf`, never part of `canonical`): a pen's statistics over a span from the data the chart
    holds, never read again for it (`spanStats`: min and max of the values held, an aggregated
    slice's own min and max, the line at the edges; the line's average weighted by time; the line's
    value at each edge and their difference; the median, sum, standard deviation of a sample and
    the control limits, mean ± 3σ, of the values stored in it, each once, `ofValues`, worked out
    only when a column shows them; how many values are stored in it, bad ones too, `points`, the Count
    column; of aggregated slices the sum, standard deviation, limits and count left
    empty with why; bad quality, gaps and time before the data missing; a
    step lane's or text pen's states at the edges and changes; kept per data and span), the time the
    data held reaches over (`heldSpan`, `brushHeld`), a drag's edges on whole steps (`snapBrush`),
    the table's groups and rows in the legend's words (`brushGroups`) and its columns
    (`STAT_COLUMNS`, with `beyond`, the time past the pen's limits at each moment, levels that cross counted once,
    the time no level was known said, nothing when none was, `beyondTime`; shown: the chart's `brushColumns`, else the view's prop, else
    `DEFAULT_STAT_COLUMNS`, `shownColumns`; read by `state.ts` `statColumnsOf`).
    During a read, rows for pens that arrived use the read's exact coverage (`heldPart`, `partial`).
    Comparisons and pens read separately use `apartHeld`. When rows cover different parts of the
    brush, each partial row gives its own times and the group gives none. A waiting pen shows as
    loading wherever the brush meets `asked`. `HistoryLoader.askedRange` keeps the read's range
    through a zoom, follows the live edge up to a pause and switches to the range on screen as soon
    as a replacement is scheduled. A refusal ends that wait even for a zoom that reused the read
    (`HistoryLoader.refusedShown`).
  - `readings.ts`: the readings the x-trace and the phone readout both say (a pen drawn from slices still read for their quality, `RenderPen.preview`, said as loading, with no x-trace box of its own, never beyond a limit, `pendingFor`; a points or centred-bar pen
    reads the mark under the pointer as drawn, `marks.marksPerPx`, with its time and how many values it averages, else as held,
    `markNear`), with the chart's
    facts handed in as a `ReadingContext`, and the trace the readout shows; an earlier bar's
    quality said of its own period (`compareBarNote`, by `bars.barFlagsAt`).
  - `legend.ts`: what the legend shows: its pens with their tooltips and groups, a step lane's
    header, the comparisons its head has room for and the earlier bars that failed or left
    periods out (`compareErrors`, `incomplete`), the phone
    readout's rows, the pen an alarm is on by its whole path (`alarmPen`); each pen's spinner and its tooltip's
    "Loading" (a calculated pen's while an input reads), its load times in its tooltip (but on a clean tile)
    and, with View > Load times, beside it (`loading`, `load`).
  - `loadTimes.ts`: each pen's load: whether it is being read and by which read (`asking`, `arrived`,
    `ended`, a read replaced never ending a newer one's; a loader's reads given up stop spinning at
    once, `abandon`), its last read's whole wait on the monotonic clock (`monoNow`) and the
    historian's `queryMs`, kept until the pen's next read comes in or ends without its data (a refresh of bars still open,
    whatever came of it, keeps them, `refreshed`), a pen's only while it shows the
    tag they were read for (`loadOf`), and their words (`loadText`, `loadTip`).
  - `penRows.ts`: the Pens tab's rows and the notes list (a pen drawn from provisional slices said as loading,
    `previews`, `PenRow.loading`; plot groups, points without gap
    points, state colours, bar summaries; a stored historian note's identity, its tag as `PathRules`
    reads it and its id, both in lower case as the gateway's `NoteMoves.key`, the one key of its
    rows, flags, lookup and pending edits, `noteKey`, or for one the historian keeps no id for what
    it holds, `historianKeys`; whether it can be changed here, not
    without an id nor cut short, `noteFixed`; a cut note's text with an ellipsis, `noteText`).
  - `discrete.ts`: lanes, step-lane segments and state colours: the one key a colour is kept
    under, the state's value (`stateKey`, never the text the lane shows), the pen's own keys that
    name a state (`ownStateKeys`), and a colour set or reset by the editor within what a chart
    keeps (`withStateColor`).
  - `flags.ts`: note flags.
  - `bars.ts`: bars per period in words, where the latest period of a range ends on the
    gateway's rule of periods (`barPeriodEnd`, `barsEnd`) and a refresh of the periods still
    open, which replaces every kept bar ending after where it starts, `qualityMixed` and
    `incomplete` kept only with the times they were said for (`mergeBars`, `barFlags`), and what
    was said of one bar's period alone, for its x-trace (`barFlagsAt`; the legend's word is the
    pen's).
  - `exportData.ts`: export (a CSV in parts of 50,000 rows, `csvParts`, a text value quoted as
    text, a number's exact digits a number, `Exact`; the xlsx without characters XML does not
    allow) and its size checks (points, cells, and the text values over the whole export,
    `MAX_EXPORT_TEXT`; an xlsx with a text value longer than a cell holds, `xlsxRefusal`); each
    xlsx sheet's XML made row by row only as the zip writer reads it, in chunks of `SHEET_CHUNK`.
  - `zip.ts`: zip, each entry's chunks counted (CRC, size) and written through its `Deflater`
    (`exporter.ts` `xlsxDeflater`: CompressionStream as they come) before the next is made.
  - `chartModel.ts`: what the chart draws from what it shows, every input handed in (the clock
    too): the axis layout and geometry (`layout.arrange`), each step lane's header, the title of an
    axis of one pen (`options.soloPen`: its label fitted to its room with its unit, `titles`; the unit
    alone without room for a name), and the option; a pen's
    `preview` (a read's provisional slices) drawn and fitted in its data's place, here only, never on a step
    lane, up to when its read was made (`PenData.readAt`), without bad-quality bands; a pen's own data held up to when
    its read was made (its `readAt`, never short of the chart's read time, which is the read before's until
    every pen came).
  - `options.ts`: the ECharts option, with its bar and comparison-bar series in `barSeries.ts`,
    limit series in `limitSeries.ts` and shared drawing helpers in `draw.ts`.
  - `ink.ts`: the colours the canvas is drawn with, the component's `--pcu-*` custom properties
    (powerchart.scss) as the browser resolves them for its theme, style and stylesheets
    (`readInk`; `InkFollower` reads again when the root's classes or style change, a stylesheet
    in the head changes or a stylesheet link loads), the theme's own when one does not read
    (`LIGHT_INK`, `DARK_INK`); the chart's own greys kept with its data (a
    false state, a note without a colour) in the theme's colours (`themed`, `themedCss` for the
    page's styles).
  - `penFacts.ts`: what a chart knows of each pen beyond its settings (name, unit, format,
    lane, states and their colours by layer (binding, chart, configuration), style, bars key,
    limits from its source, calculation references, from the tag info and bindings handed in).
  - `penData.ts`: the data per pen and per comparison with calculated pens and the cache that
    keeps them (a comparison's history and bars kept with the shift they were read for;
    calculated pens worked out only for the pens asked for, each result bounded by its inputs
    before it is made, `CalcOptions`, `CalcTooLarge`; with that budget, the series an expression
    aligns are bounded by it too, not by the chart's `calc.MAX_POINTS`).
  - `actions.ts`: the toolbar's actions for a user and a chart, why a chart cannot open, what
    a chart says as it starts (`startNotice`: nothing of the chart a saved chart opening replaces),
    and the one rule of a dialog about a saved chart: the chart generation and saved chart (id,
    revision) it opened on, `Asked`, still on screen (`stillAsked`).
  - `editor.ts`: where an editor opens and its step from pen to pen, and the chart generation it
    edits (`ChartScoped`, `editorOn`): a component's generations (`ChartGenerations`), `asked`
    moved on by every chart asked for (replies for the chart before dropped), `shown` only once
    another chart is on screen (the editors and dialogs belong to it, so one opened while a saved
    chart is on its way is the chart's still on screen).
  - `focusStack.ts`: the modal parts open in a window, the newest per chart keeping the focus; where the
    focus goes back to as a dialog closes (`focusBack`: its opener, else its Charts row, the next row or
    the list's filter, never the toolbar) or a Restore restored its chart (`afterRestore`); the item of an
    open menu a key moves to (`menuStep`); a restore's own focus given back only from nothing or its own Restore,
    also once the list read after a failure took its row away (`restoreFocusTarget`).
  - `layout.ts`: the pixel geometry of plots, lanes and axes, and a condition's row above the
    plots (`CONDITION_ROW`, `Geometry.conditions`).
  - `marks.ts`: bars and points at one spacing (`spacedMarks`, by the plot's milliseconds per pixel `marksPerPx`, with
    how many stored values each averages), from a pen's good and uncertain stored rows only (`storedOnly`, not those a view only draws, nor a bad value or a gap).
  - `penGroups.ts`: the groups the Pens tab and the phone's Pens sheet list pens in.
  - `replyOrder.ts`: the order of replies to reads that overlap.
  - `showAs.ts`: the Show as choice and the pen settings for each.
  - `multiEdit.ts` holds the Pens tab selection. Ctrl or Cmd toggles a pen and Shift replaces
    the range from the anchor in the order `groupPens` displays. `keptPick` drops removed pens.
    `shared` finds a common value or Mixed and `applyToPicked` changes the applicable pens.
    Both editors use `showAs.ts` for line settings and individual state colours.
  - `favourites.ts`: the words and order of favourites (`favouriteRows`), the stars Clear removed asks the
    gateway to take off (`clearable`, by what the gateway's clock said, never this one), a star change kept
    for a reload (`StarWish`).
  - `chartList.ts`: the Charts tab's list: its groups (by person, by the gateway's owner key; by tag,
    untagged last; `groupCharts`, tags compared as `ChartTags.key`, `tagKey`), sorts (`sortCharts`, rows
    whose counts are not known last, `countsUnknown`, and the sorts by counts disabled with why while the
    list cannot read them, `sortUnavailable`), filters (`matchesText`, `hasTags`, `togglePicked`), the tag
    chips (`tagChips`, bounded, `shownChips`), recently deleted rows' words (`deletedFacts`,
    `deletedByText`, the deletion to the second, its offset in a fold, `format.formatBoxSecond`, until when
    with its time and its offset in a fold, `restorableUntil`, `format.formatBoxMinute`, both in a Restore's
    accessible name too, `restoreLabel`; a Restore disabled with why once the time the gateway's clock
    left it (`charts.deleted`'s `now`, each page its own) has passed on the monotonic clock since its answer came, never by the
    workstation's clock (`restoreEndsAt`, `withRestoreEnds`, `restoreWhy`), the panel drawn again then, `nextRestoreEnd`, and the list
    read again as it opens a while after it was read, unless a read or a page of it is on its way, `readsOnOpen`; the gateway decides), the admins' clean-up chip by what the gateway says of it (`unusedChip`,
    `CleanUpTimes`, never this clock), a chart's opens in words (`opensText`), the groups drawn bounded
    (`shownSections`, a group's next `GROUP_STEP` rows each "Show more", `moreRows`) and the choices the browser keeps (`readPrefs`);
    people hidden and groups closed (`PeoplePrefs`, kept by owner `personKey`, never a name, under a key per
    configuration and signed-in user, an anonymous session its own, `peopleStorageKey`, read leniently,
    `readPeople`, `writePeople`, `hidePerson`, `collapseGroup`, My charts `MINE` never hidden, keys of people no
    longer listed dropped, `prunePeople`), applied in the Person grouping only: the groups shown and hidden and the
    hidden ones' matches (`splitPeople`, `hiddenPeopleText`), the tag chips counting only what the list shows,
    favourites always (`chipCharts`, `isHiddenChart`), a closed group's count with a filter (`groupTotals`,
    `groupCount`: "1 of 2"); a row's tags fitted to one line with "+n" (`fitTags`) and its opens as words
    (`opensWords`, none at 0).
  - `tagInput.ts`: the tags input by the gateway's `ChartTags` rules (`squeeze`, `addTags` split at
    commas, full-width and ideographic ones too, `addTag`, `enterPick`, `startTags`,
    `savable`, every offered tag when users may not make their own, `tagOffers`, the chart's own it no longer
    has last and never cut in both modes, `chartsOwn`, one tab stop over them, `offerStep`, none to pick, also
    none the chart carries, `noTagsToPick`);
    an input method's Enter, comma or Backspace left to it
    (`composing`, `endsTags`).
  - Small browser registries shared by the charts on a page: `sync.ts`, sync groups (the time
    a group shares is a `KeptRange`), with a Time Range's range and the zone of an expression a
    chart wrote back to it, kept as it ticks and in its value (`PickerTime`, `reflectedTime`,
    `tickTime`, `pickerZone`), and when it reads its From and To props again, also after a change
    of its zone alone (`followsProps`), the range brushes going with the pinned traces
    (`shareBrushes`, `brushesKey`; a clean tile neither brings nor takes them, `SyncLink.tile`); `urlKeys.ts`, URL keys and the page path's owner.
- `web/typescript/component/`: the React class component and its parts, one per line:
  - `Address.ts`: a plain class for the chart's place in the address bar (its claims on the
    path and its URL key, the state in the fragment, navigation, the link to copy, browser
    Back and a pasted link; a copied link holds only this chart's entry, and a chart that does
    not own the path keeps the page's path and its saved chart in that entry, `encodeEntry`; a Charts
    row's link to its saved chart, `savedLink`,
    always in its link (also the chart its own `chartId` asks for: the recipient's may ask for
    another) and in its address with a state (`idInEntry`);
    for such a chart, an entry it applied or wrote that browser Back takes away brings back its
    own `chartId` or the view's chart), with a host handed in; an anonymous session's entry kept in
    the tab as the page is left and put back into the address at the first signed-in start of that
    page within `SIGN_IN_KEEP_MS` (10 minutes), as a sign-in loads the page without it
    (`keepForSignIn`, `takeKeptEntry`: one it cannot decode dropped without a word, those of other pages
    past their time swept); the one owner of where the chart
    goes, one typed answer (`Navigation`: a saved chart with a link's state on top or as saved,
    `saved`; an unsaved chart's state, `linked`; the view's chart, `view`) at the start
    (`atStart`), on a change of its `chartId` (`onChartIdChange`, null when nothing changes),
    for a pasted link and browser Back and Forward (`host.go`), which the component puts on screen
    through its one chart transition (an address write the browser refuses leaves the address as
    it is, and the chart change goes on, `setAddress`): a link's entry counts first while the
    chart's entry in the address still names its chart and no other chart was shown (`taken`),
    also over a `chartId` binding that comes after it opened; an entry marked unsaved (any
    chart's), or a second chart's entry without a saved chart, is an unsaved chart, never the
    saved chart the path or the `chartId` names; else for the chart that owns the path, the saved
    chart its route names, also while its `chartId` binding has not come yet, and for any other
    its `chartId` (`pageChartId`, `asked`).
  - `SyncLink.ts`: the same for its sync group and the Time Range it follows (time, traces, range
    brushes and hover shared and taken, the clip of a shorter maximum range, the range prop followed and
    written back, only to the Time Range whose id its value names (`source`), worked out in
    that Time Range's zone, or the chart's for words without one, a change of which moves it
    (`keyOf`); an expression taken from the group, or brought back by Back and
    Reset, moves on in the zone it was kept with, `restored`).
  - `HistoryLoader.ts`: a plain class (no React) that reads history and keeps live values
    merged with it (a pen's provisional series drawn at once, lighter, while it still loads, on a chart
    that is not live, nothing else of its read taken from it, what the pen showed before kept under it,
    `PenResult.provisional`, its own series merged with that and replacing it, a read that brings none
    putting it back, a live value drawn on it, only while its read is open, `open`, a read that
    replaces it starting from what was under it, `onProvisional`, none over a pen's own line of a range read
    before at the same resolution, such as the clock's refresh (unless it has nothing to show there, `series.hasDataIn`, for points and bars
    `hasPointIn`, `LoaderPen.marks`), nor for a pen they would not be drawn for (`LoaderPen.noQuick`), said to the gateway per pen, each pen's
    answer marked with when its read was made (`readAt`), what the read covers so far for the pens that came
    (`arrivedCover`, the brush table's rows of those pens (never a bound pen's or one shown as bars per period, which that read does not bring, `ReadingPen.waits`), each once the data on screen is its answer (`LoaderState.answered`), never past their ends: not to now, live values or a pause;
    the others loading, a calculated pen too until the read is whole), an error said on what the pen holds as
    its own, `withOwnError`; the component takes its state through
    `series.settledAll` and `previews`; a range wholly after now empty until it starts, nothing read; each pen's load,
    `chart/loadTimes.ts`, timed from the request's dispatch to its `series` event; a read made
    `QUERY_DEBOUNCE_MS` (100 ms) after a change of the range or width settles, at once for other
    pens or a forced read; a tag whose last read came aggregated
    sent `wasAggregated` while the range is no shorter and no more raw points are allowed,
    `wasAggregatedFor`), with the
    request function and the chart's view and state handed in (its races
    are Jest tested; its state updates have no effects of their own, what it keeps changes once
    one applied; it alone decides, as a batch comes and never in an update, whether live values
    are drawn or held for a pen's history that is still on its way, `drawn`, held within
    `LIVE_HELD_PEN` points per pen and `LIVE_HELD_CHART` per chart, past which a pen's held values
    are dropped and read again as skipped ones, `boundHeld`; a live chart whose read failed waits 10 s and up to a minute before it reads
    the same again, and a whole read that said `busy` or `timeout` is made again after that wait
    on a fixed range too (also a refresh of a range already loaded, while the chart still shows
    it for the same pens, and a live refresh for values that may have been lost, forced while it
    shows the same span of the same pens; skipped values it was to bring back stay owed), what the
    chart said of it taken away once a read comes through
    (`recovered`); a pen the live subscription refused says so; a `truncated` live batch reads
    the range again once, `LIVE_SKIPPED_READ_MS` later, however many came, and the values it
    skipped are said once unless that read is raw and whole with values reaching across them,
    `skipped`, `holdsGap`; pens whose series said `busy` or `timeout`, or came not at all, are not
    loaded and are read again after the same backoff, live or not, `TRANSIENT`: those pens alone
    while the read still applies, the same pens, range, width and plan, else the whole range,
    `retry`; the component's 5 s clock of a range ending after now reads through `clockRead`,
    nothing while a failed read waits and never the exact range and pens the gateway refused).
  - `CompareLoader.ts`: a plain class beside it for each comparison's earlier history (a view's
    capsules too, each read over its own range along x less its shift, one ending after now read again every 30 s by the
    chart's clock until whole, `HistoryLoader.tickComparisons`, `tick`. The full period is part of
    `readKey`, so live updates keep a matching read even when its coverage stops at now), on the
    same `LoadCount` (each comparison read beside the chart's own read, on its own earlier range,
    whether or not that read succeeds, `readAll`; read again when the chart's range leaves what it
    covers, `follow`, which `HistoryLoader.schedule` asks once the chart's own history is there or
    on its way; an earlier range wholly after now empty until it starts; a comparison's read on its
    way kept apart from what the last one that answered covers, its pens that did not come through
    owed and read again alone over that cover after the same backoff, `CompareSlot`).
  - `LiveSubscription.ts`: a plain class for the live subscription that `HistoryLoader` hands
    the pens to subscribe: its generations and the pens a batch is for (`owns`), the numbered
    messages and their heartbeat (a number skipped or a silence past `LIVE_LATE_MS`: the history
    is read again, `heard`; none expected once the gateway answers that no pen is subscribed),
    and subscribing again after a silence or a failure (10 s, then up to a minute; a refusal is
    said and not retried).
  - `BarsLoader.ts`: the same for bars per period and each comparison's bars (a stream's range
    wholly after now empty until it starts, nothing read; the chart's own bars timed per pen as
    history is, a read given up saying no times; a bar read names
    its stream, `bars` or `compare0bars` to `compare3bars`; while the newest period grows it
    reads only the periods still open and adds them to the finished bars it keeps; its own
    clock, `tick` with the time handed in, reads every 30 s while the latest period the chart
    shows part of is open, past a fixed range's end too, and once more when that period's end
    has settled, owed until a read starts after it was asked, also past a read on its way; line
    history stays on the range's end; a stream's pens that said `busy` or `timeout`, or a read
    of it that failed so, are not counted as read and are read again alone over the same range
    after the backoff while the chart shows that range for the same inputs, else the bars anew,
    the other pens' bars kept, `Owed`; a read of every pen of the stream stands for it).
  - `LoadCount.ts`: the one count both loaders number their reads in (the load's `loadId` and
    `seq`).
  - `OverlayLoader.ts`: the same for alarm periods and historian notes (with the notes range
    rule, `notesRange`, and the visible range within it the gateway keeps notes for first,
    `notesFocus`; the part of a cut-off answer it holds whole, its focus when a note of the margin
    came, else none, `answeredFor`, and a range changed out of it read again, `notesWanted`; a note stored or removed, shown only on the chart and configuration it
    was asked for, a moved note replacing its old one in the same update unless the gateway says
    the move is `incomplete`; the notes as the chart draws them, only those on its tag pens now,
    and its pending edits kept only for its tags, `historianNotes`; the notes it shows, the one
    set its plot, note flags and notes list are made from, none while Notes is off,
    `shownNotes`).
  - `SavedCharts.ts`: the same for saved charts and stars (list, open, save, delete, the order
    of their answers, star clicks kept across a reload; a clean display reads no list; the saved
    chart on screen takes what the user may do with it from the list and a check, `withAccess`,
    the newest asked of either winning, for that chart as its generation shows it, `accessKey`,
    a denial that the chart is there (`noAccess`, `removed`, `notFound`) as much as a confirmation;
    a write's answer the gateway says is hidden from the user read as its id only, `HiddenWrite`);
    a rename or share of a listed chart at the revision listed (`updateListed`);
    a delete's rows gone at once from every list (`remove`, `removeListed`; after `busy` no list read
    again, so the retry gets the turn); the clean-up list (`loadUnused`, `refresh`, `cleanUpOf`,
    `CleanUpOrigin`); Recently deleted in pages and restore (`loadDeleted`, `loadMoreDeleted`,
    `deletedVersion`, `restore`, a read on its way said as `reading`, `deletedReads`, each page's rows given their monotonic restore end by its own `now`, `withRestoreEnds`); a chart's weeks (`usage`); a list whose counts were busy read again
    after `COUNTS_BUSY_RETRY_MS`, what it showed kept meanwhile (`keptCounts`, `busyWait`); a saved
    chart left on screen in a visible tab sent as a daily open (`daily`, never while the document is
    hidden, one due sent as it shows again, `visible`, `onVisibility`, `DAILY_EVERY_MS` and up to `DAILY_JITTER_MS`
    after the open or the last attempt's answer or failure, on the monotonic clock only: the gateway
    decides the day); never an open counted in the Designer (`host.countsOpens`).
  - `SavedChartDialogs.ts`: a plain class with a host for what Save and the dialogs about saved
    charts (Save, Save a copy, Rename, Share, Revert, Delete) and a saved chart found gone do on
    screen; each dialog keeps the chart it opened on (`Asked`), closes once that is no longer the
    chart on screen (`changed`, from componentDidUpdate) and a submit of it is refused; a write
    answered hidden attaches no saved chart, the one on screen detached (`detach`, `hiddenWrite`);
    a delete from a Charts row or the clean-up list (`openDeleteListed`, `submitDeleteListed`, its
    `listedAt` and a warning when opens were lost), a busy refusal leaving the dialog open for a retry;
    Rename and Share from a Charts row (`ListedSave`, `openSaveListed`, `submitSaveListed`: the chart on
    screen at that id and revision takes the usual dialog, any other its own, asked by id and revision);
    a delete's toast **Undo**, which only restores and attaches the deleted chart's unsaved copy still on
    screen to it, edits kept (`undo`), the toast saying the chart is also in Recently deleted (`deletedToast`); the usage dialog (`openUsage`, busy counts read again,
    `USAGE_BUSY_AGAIN`, then `USAGE_BUSY_LATER`, a failure its error alone); the list's dialogs belong to
    the chart and configuration generations they opened in (`ListScope`, `inScope`).
  - `TagInfoLoader.ts`: the same for tag info and limits (what is not known or asked yet,
    limits read again, the order of their answers).
  - `NoteDialogs.ts`: as `SavedChartDialogs`, for what the note dialog does on screen (open, submit
    to a tag pen's historian or kept with the chart, remove; a change of a historian note that can
    no longer be stored there refused with why, its draft kept, `unsaved`); the dialog keeps the chart generation it
    opened on, closes once another chart is on screen (`changed`) and a submit of it is refused; a
    write's answer closes or fails only the dialog that asked, a refused one keeping its draft with
    the gateway's message. The historian writes stay `OverlayLoader`'s (a change or removal it
    refused, and any note write that timed out, reads the notes again, `refusedChange`).
  - `ConfigLink.ts`: a plain class with a host for the chart's configuration: the start (`init`,
    made again after the backoff), a switch of configuration (`switchConfiguration`, from a change
    of the `configuration` prop) and a `configChanged` event from the gateway (`gateway.ts`,
    `onConfigChanged`, `changed`): `init` read again, the newest read taken, a read that did not
    come through made again after the backoff, and taken in place (the component's `takeConfig`:
    the user's permissions, its problem, its limits, the chart on screen cut only when it no
    longer fits and only for itself, `SyncLink.onLimits` from the chart then on screen; state
    colours, alarms and the saved charts' list); one that came or went, or whose chart table
    changed (`chartTable` when the gateway names it, else whether it saves charts), is a switch of
    configuration (`chart/actions.ts` `configChange`). Every change taken in place starts the tag
    tree and search again (`treeGeneration`) and reads the tag info again, a failed one too
    (`TagInfoLoader.renew`); one whose `readRevision` moved, or not said (`readPolicyChanged`),
    first clears history, bars, comparisons, notes, alarms and tag info (`clearReads`), the chart
    and its settings kept, and reads them again.
  - A switch of configuration (`ConfigLink.generation`) resets each loader: nothing asked under
    the old one lands, the saved chart on screen and its list go (a chart the view asks for
    opens again), and `SidePanel` starts its tag tree and search again (`treeGeneration`,
    `TagTreeLoader.restart`).
  - `ChartOutput.ts`: a plain class with a host for props.output: the range bindings read
    (`outputRange`, from as far back as a comparison needs), sampled while live (`liveStep`), held
    at an export's range (`capture`, `hold`, `release`; the export checks its bound pens against
    that same range), and the end a range-bound pen should cover (`coverWanted`).
  - `PowerChartUltra.tsx`: the component: its state, the classes above wired to it, and render
    (what it draws kept while its inputs are the same, `chart/chartModel.ts`); the one chart
    transition of `Address`'s `Navigation` (`go`), and the chart generations (`gens`): a chart
    put on screen at once moves both on (`newGeneration`), a saved chart opening asks first and
    moves `shown` on only once it comes (`shownChanged`), which closes the editors of the chart
    before (a calculated pen's draft too) and refuses their submits; a view of a condition
    (`viewPlan`, `shownChart`: the chart as drawn, its range the part of the view's x shown,
    `viewWindow`), with the chart's own state (`real`) kept for the toolbar, the address and saving,
    and every pointer callback's x turned back into real time.
  - `props.ts`: the component's props, read from the property tree (bound pens, annotations and
    comparison times the same copy while their JSON text is, `plainProp`), and whether it is drawn
    in the Designer (`inDesigner`), where neither component writes its props: the Designer saves every
    prop a component holds with the view (8.3.6, `exportPropertyTreeForSave`).
  - `gateway.ts`: the browser end of the gateway delegate (requests, `series` and `live` events,
    the browser's deadline).
  - `Toolbar.tsx`: the toolbar: title, changed mark, star, Save, the box zoom, pan and range brush
    tools (one button each, the one in use pressed; on a phone the brush in the chart menu), the time
    picker and the Plots, View, Export and chart menus; with a condition on the chart, View lists
    Capsule Time under Compare with and Chain View under Time, and a chip beside it says the view on
    (`ViewChoice`, `renderViewChip`); View's **Load times** (`PowerChartUltra` `LOAD_TIMES_KEY`, in the
    browser's storage); a read on its way (history or any pen's) said to a screen reader only once it
    has run `LOADING_SAID_MS` (`LoadingStatus`), the legend's spinners showing it, and shown there too
    while a phone's readout takes the legend's place (`loadingSeen`).
  - `TimePicker.tsx`: the time picker (From and To, calendar, quick ranges, arrows, zoom out,
    Live), shared by the chart and the Time Range component.
  - `SidePanel.tsx`: the side panel's Tags (tree and search, then the bound pens), Pens (with
    **+ Add…** for a calculated pen or a condition, a condition's two views on its row and, while
    one is on, its capsules to pick, up to `MAX_REFS` closed periods pinned as Capsule Time
    references (`renderPin` excludes periods cut by the range, `rough`, `unsure` or longer than
    `MAX_REF_SPAN`). Removing the last reference in `renderRefs` focuses a pin or the period selector) and Charts tabs (grouped, sorted and filtered by `chart/chartList.ts`,
    tag chips, rows in two lines (visibility, title, star and ⋯; then owner, tags fitted with "+n" and opens),
    the row's ⋯ on every device (Copy link to chart, Usage, and for who may change it Rename, Share and Delete
    last); grouped by person each heading a disclosure with a ⋯ to hide or show that person, **Hidden people**
    at the end of the people (`hidePerson`, `showPerson`, the "hidden" status line with Undo, `hidNotice`, the
    focus on the next heading), kept in the browser's storage under the `peopleKey` prop (`setPeople`); a list the gateway
    cut says so, `ChartsNotAll`; worked out again only when its inputs change, `listMemo`, and drawn
    bounded, `groupsShown`, `groupRows`; the admins' clean-up list, `onUnused`, `cleanUpSection`, its chip's why under
    the chips, `pcu-unused-why`; **Recently deleted** at the bottom, `renderDeleted`, each row's tags as
    chips, `DeletedTags`, a disabled Restore's why in its row, `pcu-deleted-why`, its end watched,
    `watchRestoreEnds`, read again when opened a while after it was read and no read nor page of it is on its way, `toggleDeleted`;
    after a group's Show more the focus on the first row it drew, `showMore`, `focusNewRow`; the focus after a Restore,
    `focusAfterRestore`, given up once the list read after a failure fails or is `RESTORE_FOCUS_WAIT_MS` late); it keeps the tag tree and search while it
    is open, whichever tab shows; when `hideTagsWithoutHistory` changes (the gateway reads the prop
    itself) it starts the tree again and searches the query typed again (`TagTreeLoader.restart(true)`).
  - `TagTree.tsx`: the Tags tab's search box and tag tree, or the search's results, as drawn
    (what a search that found nothing says, `SearchNone`).
  - `TagTreeLoader.ts`: a plain class for what they hold (roots, folders read and open, the query
    and its results, a search once typing pauses): a folder closed while it is read stays closed
    when its answer comes, one being read is not read twice, and nothing asked before a start
    again (`restart`) or after the panel closed is shown.
  - `ChartCanvas.tsx`: the ECharts canvas and its pointer work (box zoom, pan, wheel, axis
    drag, traces, hover; a middle-button drag pans whichever tool is in use; with the range brush a
    drag, a finger's too, or Enter twice from the keyboard marks a brush, `DragTool`), and the
    brushes' bands with their number and ×.
  - `BrushTable.tsx`: the range brushes' statistics under the chart (`BrushTable`: a group per
    brush with Zoom to and ×, a row per visible pen and comparison, Clear all) and a phone's in the
    legend's place (`BrushReadout`: one brush at a time, the newest of it and a pinned trace shown),
    each in the columns shown; the table's **Columns** menu (kept in the chart's `brushColumns`)
    and its border with the chart, dragged or moved with the arrow keys for another height, kept per
    chart in the browser's storage (`PowerChartUltra` `brushHeightKey`: a saved chart by its id, an
    unsaved one by its view and place in it, the height going with it when it is first saved).
  - `Dialogs.tsx`: the modal dialogs (save with its tags, confirm with an optional warning, note,
    comparison, a chart's opens per week, `UsageDialog`, `USAGE_NOTE`).
  - `TagsInput.tsx`: the Save dialog's tags: chips, typing, suggestions and "This chart's tags" (under a visible
    heading of that name, below the suggestions and how many more typing finds) as one tab stop
    (`step`), the first again once the text typed changes; a suggestion picked from the keyboard moves the focus to
    the next one (`pickedAt`), unless the pick took a typed text away; then, as one clicked or a tag removed, it
    goes back to the input (`refocus`), so Escape still reaches the dialog; with no tags to pick, no input, no
    refusal of a text typed and a line saying so (`Dialogs.tsx` then saves no text typed before).
  - `DerivedEditor.tsx`: the editor sheet of a calculated pen or a condition (its inputs with
    their reference names, dragged or clicked into the expression and renamed there, a pen that
    would make a cycle refused; Start from, the Functions reference, the result over the chart's
    data now, and a condition's minimum and bridge).
  - `PenEditor.tsx`: a pen's settings in the editor sheet (a new plot and a state colour by the
    rules of `axes.placePen` and `discrete.withStateColor`, a refusal said with why; its axis's Min
    and Max typed, applied on leaving both fields, Enter, closing or stepping to another pen by
    `axes.typedScale`, and Automatic. `PowerChartUltra` shows why a scale or limits could not be
    applied on leaving the pen (`onDiscarded`)).
  - `MultiPenEditor.tsx`: the settings of several picked pens ("Editing N pens"), each field Mixed
    where they differ and a change set by `multiEdit.applyToPicked` as one chart change.
  - `LimitsEditor.tsx`: a pen's limits section in it, with **From a pen**: the chart's other numeric
    pens dragged onto a level (as inputs into an expression) or picked for one (`follow`, `unfollow`;
    the component hides a pen as it starts to give a level).
  - `errors.ts`: a failed request's text and code, and the codes of a read that did not come
    through this time, read again after the backoff all loaders share (`TRANSIENT`, `backoff`),
    and a chart's start made again after it when it did not come through (`startAgain`); the writes
    (`WRITES`, beside the gateway's `SavedChartRequests.writes`: saved charts, stars and notes), whose
    timeout says they may still have been made and where to look (`timeoutText`, used by `gateway.ts`).
  - `measure.ts`: text widths from a canvas for the label fitting in `chart/names.ts`.
  - `pageCover.ts`: how far an element of the page floating over the component's bottom edge
    (the app bar toggle, a chat button) reaches up into a panel or sheet, so its last rows keep
    that room free.
  - `exporter.ts`: an export from start to file (`exportChart`, over the chart as the export
    started with the range `ChartOutput.capture` gave, and a small host, `ExportHost`): a range
    starting after now asks nothing (`NothingStored`); props.output held at that range for bound
    pens and their wait against it (`waitForBound`, a binding whose range is none refused with
    why), released also on failure; every column named once as it starts; stopped at once,
    `ExportCancelled`, when the chart switches configuration (`onSwitch`); its input (`exportRequest`: only the
    calculations the file needs, at most 20,000,000 calculated values); its reads (`readTags`,
    with its read, file and text budgets, the points and text counted as pages arrive, the rows of
    every bound pen the file needs first (its points and text both, numbers too, before the gateway
    is asked anything), hidden inputs of its calculations too, and calculated results after,
    all before the table is built) and its file (`runExport`).
  - `LegendHead.tsx`: the legend's head with the comparison and alarm lists, plain components
    the chart hands what they show.
  - `Legend.tsx`: the legend with the phone readout, which glides to its cues with its own
    animation so a new trace's reset to the top stops it; a loading pen's spinner in its swatch's
    place after 250 ms (`LoadSwatch`, also in the phone's Pens sheet, and on "+N more" for a pen it
    folds away, which its description says) and on a desktop its load times after the unit, room kept for them in every fit so
    the columns never move (`timesBeside`, `LOAD_TEXT_ROOM`); a phone's in its Pens sheet, opened
    while they are on and a pen has times to say by a **Load times** button in a free cell, else by
    "+N more" in its last pen's place (`timesSheet`; the grid's tab stop and the focus kept on what
    it still shows, `tabStop`); its rows named the same as a read comes and goes, their loading and times their description; that sheet modal for the keyboard (the focus on its Close as it
    opens, Tab kept in it, `onSheetKey`, and back to its opener as it closes).
  - `ChartSettings.tsx`: the chart's settings sheet (what the Plots and View menus set).
  - `Sheet.tsx`: the editor sheet (docked, below the chart or taking it over, modal for the
    keyboard) and its sections.
  - `Star.tsx`: a chart's star and what a failed star click says.
  - `penDrag.ts`: a pen dragged from the Pens tab or the limits editor, with the chart it comes from (`setPenDrag`), taken
    only by that chart (`penDropped`, by the component's `dragScope`): pen ids are each chart's own.
  - `focusTrap.ts`: the window's one `FocusStack` of open editors and dialogs and the control
    the focus goes back to.
  - `TimeRange.tsx`: a second component (`mustrysolutions.powerchartultra.timerange`,
    descriptor `TIME_RANGE` in `PowerChartUltraModule`, schema
    `powerchartultra.timerange.props.json`): the time picker on its own, whose `value` a
    chart's `range` prop follows.

Protocol:

- **Messages and numbering.** The browser sends `request` events `{rid, op, ...}`; the
  gateway answers with `response` `{rid, ok, data|error}`, streams history per pen as
  `series` events (`{loadId, seq, key, series}`, the series with `queryMs`, its historian reads'
  time on the gateway, as each pen of a bars answer has: a history request carries `loadId`, a
  random text per component load, and `seq`, a counter within it, and each pen's `key`, `path`,
  `discrete` and optional `wasAggregated` (a guess that spares a count, never trusted for what is
  drawn) and `noQuick` (no quick slices for it: its line of this range is on screen already, or none would be drawn);
  with `provisional: true` (the chart's own reads of a range that is not live, stream `chart`), a pen whose
  line is read aggregated on a historian of a known type is first sent as a series with
  `provisional: true`, its quick slices (`HistoryService.provisional`), checked as any series right
  before it goes (its tag read again after the quick read: a refusal gives the read up with why, a read
  not answered in time while the request has time left only leaves the slices out) and never after the
  pen's own series, which follows as always; a newer `seq`, or another
  `loadId`, replaces what came before, so no clock decides; a `bars` request carries
  `stream`, `loadId` and `seq` the same way, numbered in bars streams of its own beside the
  history streams of the same name, and answers with its `loadId` and `seq`, at most
  `HistoryRequests.MAX_ANSWER_BARS` bars in one answer, a pen past it refused unread) and live
  values as `live` events (numbered `n` from 1, an empty one at least every 5 s while pens
  are subscribed: a skipped number or a silence makes the chart read its range again; a
  `live` request carries the same `loadId` and a `gen` counted within it, and each batch
  says its `loadId` and `gen`; the gateway notes a live request's `loadId` as it arrives and
  refuses one of an older load, its cleanup included). A `live` request is answered
  `{gen, applied, subscribed, refused}`: `applied` false when a newer generation or load was
  applied already, `subscribed` how many pens are, `refused` the keys of the pens not subscribed
  (outside the roots, or not readable under the session's levels); a pen refused there never
  appears in a batch, so this answer is the only place that says so. Once a change of a
  configuration has applied (its settings edited, enabled, disabled, renamed away or to it, its
  tables' check failed or recovered: what runs under its name replaced by one its charts are told
  something else of, so a configuration kept from saving is not reported on every other edit),
  each chart component whose `configuration` prop names it (ignoring case) gets a `configChanged`
  event, no payload, and reads `init` again; `init`'s `configuration.chartTable` is another text
  for another chart table (a hash of its connection and prefix), null when none is set, and its
  `configuration.readRevision` another text once what decides what the chart may read and see
  changed (a hash of its browse roots and allowed historians, ignoring case and order, its alarm
  journal and whether its settings are valid; never a description, limit, state colour or role),
  null when no configuration runs; the chart then reads what it shows again.
- **Authorization.** Every request is checked on the gateway: the user comes from the
  session, the configuration from the component's props (read on the session queue), every
  tag path against the configuration's roots and historians. A request keeps one context
  across every wait, `perspective/ChartRequest`: the configuration selection it arrived under,
  its identity (the session's identity provider and username as the session had them when its
  event was handled) and its deadline; what it may do is never kept across a wait.
  `perspective/Authorization` is the one step that says what it may do now: the selection
  still the component's (its generation), the configuration of that name as it is now
  (rules, permissions, chart table, alarm journal; one whose settings did not validate is
  refused with why, `Configurations.Active.invalid`), the session's user now, which must still
  be the request's identity (else `stale`: a sign-in or sign-out meanwhile; for a moved note's
  removal the `incomplete` answer), and its security
  levels now (`tags/TagAccess.Clearance`, carried in the read rules). Its identity is asked at
  dispatch (`Authorization.sameUser`), the whole step when a request starts, again after each read (a tag's historian and its read permissions read
  again), right before
  every write (a saved chart, a star, a note), and right before every answer that carries
  protected data goes out (each history pen, each pen of a bars answer as the answer is put
  together, an export page, notes, alarms, a saved chart, the chart list, browse, search,
  tag info, the share roles). That last check reads nothing, so nothing waits between it
  and the send or write, and the request checks its own object against it: the chart the
  user may read or change now (`SavedChartRequests`), each tag inside the roots and the
  historian its data came from, the security levels its read permissions were checked under,
  the range actually read with a bar's whole edge periods
  (`ReadAuthorization.stillAllowed`, `HistoryRequests.publishable`, `OverlayRequests`, `ExportPager`), the
  folders and tags shown (`TagRequests`). A request whose chart table or user changed
  meanwhile is refused as `stale`; once the component switches configuration, nothing read
  under the old one is sent and export tokens are dropped.
- **Tag read permissions.** A tag's own read permissions apply through `tags/TagAccess`, the one
  check: a read of the tag's name under the session's security levels, which the provider answers
  from the tag's configuration, never its value (a device that is down makes the value bad, not
  the name). Good allows; `Bad_AccessDenied` refuses; `Bad_NotFound` (a retired tag, or a provider
  gone) is no refusal, as before, since there are no permissions to refuse by and the tag's history
  may outlive it; any other answer (a remote provider down answers `Bad_NotConnected` for every
  path, no answer at all) means the provider could not establish the permission and refuses, with
  why, also when no historians are named; no answer in time refuses the request. History,
  bars, export pages, notes (read and written) and alarms ask it through `ReadAuthorization.allowedTag`
  and `allowedTags` before and after each read. One rule (`history/ReadAuthorization`): a permission
  result holds for the levels it was read under (a read whose levels changed while it was pending is
  made again under the new ones), the final check refuses levels other than those, and an answer
  that waited (a bars answer for all its pens, a live batch) has its tags read again in one bounded
  pass under the levels then (`recheck`, 5 s at most, for bars also by the request's deadline)
  before it goes out. Browse, search and tag
  info before reading and
  after (browse and search: what they collected, in one read after all their other reads, by the
  request's deadline), with the same levels again right before the answer; a live subscription
  before it is made, each value as it comes (the listener's `getSecurityContext`, a refused value
  stops the pen) and each batch's tags again right before it goes out (a pen refused then stops
  unsent; a check unanswered in 5 s, or read under levels the session no longer holds at the send,
  drops the batch, reports its pens `failed` and skips a message number; so does the last check
  once the batch is put together, reading nothing: those levels still held, and the live request
  that set the pens still the component's selection, its configuration running and allowing each
  tag, its user the session's, `history/LiveFeed.Grant`). The
  module's other tag reads (`TagInfoReader`) are made as the gateway, since a read without a
  context is refused for such a tag.
- **Historians.** A read of history, bars, an export page or notes reads its tag's
  historian before the read and again after it; its data goes out only when both name the
  same historian and the final check still allows that one (else `ReadAuthorization.Moved`,
  the chart reads it again). The platform's read itself is built from the tag path through its
  tag provider (`HistoryService.qualified`, `prov:default:/tag:Plant/Flow`) and finds the tag's
  historian on its own: the guarantee is these names compared around the read, not a read aimed
  at a historian. A note write takes its place on the query threads
  by the historian its tag was allowed on (with none named, by its tag's historian, which may wait
  for a tag read), then reads the tag's permissions and historian again, then the final check and
  the deadline, then the write, with nothing read in between. All of this only while the configuration names allowed
  historians: with none named, `ReadAuthorization.allowedTag` and `allowedTags` read no historian
  for the check (`Allowed.historian` null), nothing is compared around the read, and the final
  check refuses such a read once historians are named meanwhile. Tag info, browse and search
  likewise judge a tag's history settings only against named historians; then settings that
  cannot be read count as not allowed (`TagInfoReader.History.known`), never as no history.
- **Chart table.** `charts/ChartService` is the one boundary to the chart table: a list reads
  the user's stars, then the candidates newest first in pages of 500 (`ChartList.LIST_PAGE`)
  until one more chart the user may open than it lists, or none are left, keeping only those,
  then the star counts of those and the starred charts only, then their opens (`ChartOpens.openCounts`:
  in the last 30 days, by how many viewers, the last open; a failure is `usageProblem`, the list
  goes on), then the rows of those same charts
  read again, each once, the rows its answer is built from (`ChartService.listing`, read by
  `ChartList`); the counts
  and the rows in statements of at most 1,000 ids each (`ChartStore.MAX_IDS`, well under SQL
  Server's 2,100 parameters): every title, visibility and owner it tells is as stored at that
  read, checked against the grant once all are read, and it never says two things of one chart
  (`ChartService.Scan` asked before every statement after the first, before each batch of the
  counts and of the rows too: the deadline, and the grant, stale once the configuration's
  permissions or the user's roles changed, so no batch starts past either); a scan of more than
  one page then reads the candidates saved since `ChartList.SAVED_MEANWHILE_MS` (2 minutes)
  before the list started once more, newest first, and keeps the newest of both, each chart once
  as last read, so a chart saved during the scan, which moves ahead of its cursor, is not skipped;
  that read holds at most what the scan kept and as many charts as it lists and one more that no
  later row can move (`ChartList.Meanwhile`), and stops once that many were saved later than
  where it is.
  A list or an opened chart tells each chart as it was when its row was last read for that
  request, under the user's grant at that moment; a sharing change (or a delete) committed after
  that read applies from the next request (reading the rows again before the answer only moves
  that moment). A write asks its
  `ChartService.Guard` (`Authorization` again, the request's deadline) on the connection it
  writes with right before its statement, after every read it made, and an update or delete
  only writes the revision it checked. A delete names the revision the user confirmed and is
  a conflict once the chart was saved since; a star is inserted from the chart row only while
  that row is still the revision allowed and not deleted (else read and allowed again). Every
  answer is put together right before it is sent, under the grant and the component's selection
  then, reading nothing (`SavedChartRequests.Read`, `Made`): a list or an opened chart whose chart
  table, configuration or user changed since is refused as `stale`; a write that was made
  (create, update, rename, share, delete, star) is answered as made, never as failed (see Reads
  and writes), the grant then deciding only what it shows (once the user may no longer read the
  chart or the grant changed, nothing of it but its id: `{chart: {id, hidden: true}}`; a delete
  also says the `revision` and `deletedAt` of the deletion it made, whatever the grant is then, so
  its Undo names that deletion: they tell nothing of the chart but when the user's own delete
  happened). A configuration's problem is cleared by a
  list that went through only once its answer has gone, and only while the configuration still
  runs with the chart service that answered (`Configurations.markHealthy`). A write still running
  at the request's deadline is answered `timeout` saying it may still have been made. A write's
  acknowledgement is recorded the moment its statement succeeded, before its statement and
  connection are closed, and a failure closing them is logged under a reference, never answered.
- **Opens and tags.** `charts.open {id, shown: true}` (the chart opened for the screen, never a
  check of the chart on screen) is counted only once its answer went out, on the UTC day it went, once
  per person (an anonymous session: per session) and chart a UTC clock minute, the first open of a day
  always; never from the Designer; best effort (`charts/ChartViews`). With `daily: true` (a saved chart
  left on screen in a visible tab, sent about once an hour) the gateway counts at most one per viewer, chart and UTC day
  by its own clock, all anonymous sessions one viewer; it answers as any open and never says whether it
  counted. Rows go to `<prefix>chart_view`, one per chart, day and viewer, the viewer an HMAC-SHA-256 of
  the identity under a key kept outside the chart database (`KeyedHash`), kept 400 days. A marker row
  says when the table started counting and holds the table's random id, by which opens that could not be
  counted are remembered (in memory, and in two marker rows with the next count) for 91 days; the key and
  that memory are one gateway's own. Each listed chart (and favourite) carries `tags`, `createdAt`, `ownerKey`
  (random per gateway run), `personKey` (its owner's code for this viewer, the same over restarts),
  `opens30`, `viewers30` and `lastOpened`; the list `countingSince` and, by the gateway's clock,
  `unusedSince`, `unusedFrom` and `cleanUpReady`, or `usageProblem` with why (past the 5 s budget, the
  start not known, `START_UNKNOWN`; `usageBusy: true` when another read held the database's turn: the
  browser reads again after 3, 10 and 30 s). `charts.list {unused: true}` (admins only) answers
  `{items, unused: true, unusedSince, countingSince, listedAt, opensLostSince?, truncated?}` once counting
  has run 30 days: the charts made and saved before `unusedSince` and not opened since, least recently
  opened first, at most 5,000; on the usage threads within `CLEAN_UP_BUDGET_MS` (else `timeout`,
  `CLEAN_UP_BUSY`), every statement given what is left of its request. `charts.delete {id, revision,
  listedAt}` from it is refused `stale` when the table counts again since (`COUNTED_AGAIN_SINCE_LISTED`),
  a conflict when someone else opened it since or that cannot be read (`OPENED_SINCE_LISTED`), and
  `busy` when its reads did not get their turn (`DELETE_BUSY`: nothing written, try again); each of its
  statements, from the chart's first read and the claim to the delete, given what is left of its request. These guard
  the clean-up flow, never security: a plain admin delete carries no `listedAt`. A delete takes no star
  off and is acknowledged `{id, revision, deletedAt}`, the deletion a toast's Undo restores.
  `charts.deleted {after?}` answers a page of the charts deleted in the last 30 days (the user's own, an
  admin's all) `{items: [{id, title, tags, owner, mine, revision, deletedAt, deletedByYou, deletedBy?,
  deleterUnknown?, canRestore}], more, restoreDays, now}` (`now` the gateway's clock as the answer is put together), `deletedBy` to an admin only. `charts.restore
  {id, deletedAt, revision}` (a write) clears that deletion within its 30 days, a revision on, saved by
  who restored it; `notFound` for anyone who may not see it, a conflict when it changed since.
  `charts.star {id, on: false, removedOnly: true}` (Clear removed) takes the star off only when its chart
  cannot come back by the gateway's clock, else `{id, starred: true, kept: true}`; a list's favourite
  without its chart says `clearable` by that clock. `charts.usage {id}` (a read under the checks of
  `charts.open`) answers `{status, id, owner, createdAt, weeks: [{start, opens, viewers}] (26), opens,
  viewers, lastOpened, countingSince}`, or `problem`, or `busy: true`; counts only, never who. A create
  or update takes `tags` (an older browser's `folder` as one tag), cleaned by `ChartTags.Policy`; a
  value its column cannot hold is refused with why (`ChartStore.fits`).
- **Notes.** A note is changed or removed only in its turn over the gateway
  (`overlays/NoteMoves`, by the tag's provider path and the note id, so every configuration and
  session takes the same lock: a text edit, a move and a removal alike, each waiting for the one
  before until its deadline at most). In its turn a move asked again stores no third note, before
  anything is read: the replacement the gateway recorded for the same move (that note from the
  same time, the same new times and text) within 5 minutes is taken by its id, also from another
  session, before the historian lists it and after it stopped listing the note it moved, and only
  the removal is made (none when it was made already), in the turns of the note and of that
  replacement, and only while the replacement's historian lists it then (else the note is kept and
  the answer is `incomplete`); a removal or change of a recorded replacement takes the turn of the
  note it replaced too, all turns in one order, so a replacement is never removed while a move
  asked again removes the note it replaced. Any other change or removal reads its note
  again from that tag's historian at the note's time (a change names it as `noteTime`), and is
  refused as gone (`NOT_FOUND`) when a move or removal on this gateway took it away within those
  5 minutes (the historian may still list it) or its historian does not have it there; so a text
  edit never writes back a note a move took away (the TimescaleDB historian upserts by id). A note
  whose stored text is longer than 1,000 characters (written elsewhere; the chart shows it cut) is
  neither changed nor removed: refused with why, as read in its turn (`HistorianNotes.TOO_LONG`;
  a move asked again keeps the note at its old time when it grew so meanwhile, `LONG_KEPT`). A note
  the historian keeps at the new times with the same type and text is never taken as the
  replacement: the move stores its own beside it. Then each write (an add's too) takes its place on
  the query threads, the tag's permissions and historian are read again, then the grant and the
  deadline asked right before the write, nothing read in between (for a move again before its
  removal, in the same place). A notes read keeps the newest 1,000 over every
  tag as it reads (`truncated` says some were left out), those touching `focusStart` to
  `focusEnd` (optional, the range on screen; without them the whole range) first, the margin
  only with room to spare, within 2 MB of note text, each note's text at most 1,000 characters
  (`cut: true` when longer; the id null for a note without a storage id: the chart edits
  neither); it reads each tag in windows newest first,
  stops at 50,000 notes handed over and starts no window's read past its deadline. Once a moved
  note is stored at its new time, its id is the answer, also when the request then runs out of
  time or fails (`incomplete` until its old one is removed, `HistoryRequests.Write`). A write
  stored is answered as stored: the grant is asked right before each write, never again once it is
  done, so a configuration change or a sign-out during the store does not turn it into a failure
  (asked again, the chart would store a second note). A write that started and is not known to be
  stored by its deadline is answered `timeout` saying that it may still have been made and to look
  at the notes list before trying again (the browser's words for it, `errors.ts` `timeoutText`);
  one that never started, with the plain timeout.
- **Queues.** A queued request is dropped, never run, once its deadline has passed when a
  thread takes it up, and no saved-chart write happens after it. History, bars, export
  pages, notes (read and written) and alarms never hold a request thread: they are read on
  the session's `ReadQueue` (at most 1,000 waiting per session, 10,000 on the gateway; a
  replaced or expired read leaves it unread) and answered when read or at the request's
  deadline. Saved charts, the share roles (`charts.shareRoles`, asked when the share dialog
  opens: `{roles, problem?}`), browse, search, tag info and export starts run on the
  session's work queue (threads of their own, at most 3 per session) with the request's
  deadline: answered once, at that deadline at the latest even while the call still runs, its
  place given back then (`perspective/WorkRequests`), so init, history, bars and live never wait
  behind a slow chart database, user source or tag provider, nor a session's later work behind a
  call that never ends; a user source's role lookup runs on lookup threads of its own and is
  waited for 10 s at most (`ShareRoles.within`), so it frees its work thread; an export
  start reads its pens' historians in one tag read, all of it by the request's deadline. A
  live request's permission read holds no thread either: it is awaited until the request's
  deadline (`perspective/LiveRequests`), and the subscription is made once it answers.
- **Timeouts.** Every chart database statement asks its driver to give up after 30 s
  (`setQueryTimeout(30)`, `ChartStore.prepare`; a driver that does not honour it runs the statement
  as before, so the request's deadline still answers it). A tag read made within a
  read on the query threads (a tag's historian, data type and store rate, and the historian its
  place on the query threads is taken by) waits until that request's deadline at most, so none
  keeps a query thread past it unseen by `QueryThreads`. Every tag read of a tag info request
  (read permissions, info, history settings, limits) waits until its deadline at most, and no
  answer is put together past it. A tag search ends after
  30 s with what it found, and a newer search of the chart stops the one before. Timeouts
  are staggered: one platform read 90 s, a history request 120 s (from its arrival, the one deadline its reads and queue wait share), the browser 150 s
  (`web/typescript/component/gateway.ts`). These are response deadlines, not the provider's
  runtime: the platform's history API has no timeout or cancel (8.3.6), so a read a
  historian never ends keeps its query thread after its request has answered. Such a read
  gives its session's place back at its deadline (a session's 6 places, `ReadQueue.READS_RUNNING` of
  the 8 query threads, are its allowance, so a chart's pens are read side by side,
  not the threads), is made up for with a spare query thread (at most 8 over the gateway),
  and a historian holding 2 of them has its new reads refused as `busy` with why, until one
  ends (`QueryThreads`, logged once). Notes reads and writes take their place there by their
  tag's historian, alarms reads by their journal. A bar pen reads at most 2,000,000 stored
  values one by one (counted first by the historian's Count, and as the read gets them, whatever
  their quality: a read past it keeps nothing and drains; no historian's count or share of
  good lets it leave a part unread, on any historian): above that, or
  when they cannot be counted, its bars are the historian's own aggregates, marked
  `qualityMixed` (they may include bad values), and a period with a slice the historian gives
  no usable aggregate for, or a zero count beside a number, has no bar, the answer marked
  `incomplete`; an average there is Sum over Count only where the Count counts what the Sum adds
  (the Core historian), else the historian's own average of a whole period. A failed aggregate
  read fails as it is (a reference); "gives no sums" is said only of a read that succeeded
  without them. A line's slices the aggregates leave unsure are read one by one up to 200,000
  values and 50 reads per pen (`HistoryService.SETTLE_LIMIT`), the rest drawn uncertain.
- **Reads and writes.** A request's answer is one of two kinds, apart in their types from the
  request classes to `perspective/Answers`. A read's (history, bars, export pages, notes, alarms,
  browse, search, tag info, a chart list or an opened chart, init) is protected data: its request
  checks its own object right before it goes out, and the read publisher sends it only while the
  component still selects the configuration it arrived under, else `stale`. A write's (a saved
  chart created, changed or deleted, a star, a note stored or removed) is a `Committed`: the write
  records its acknowledgement the moment its statement commits, before any read that only
  completes its answer (a chart's star and count, its row), and from then on its request is
  answered with it or with the write's fuller answer, never with a failure, `stale` or a timeout:
  not at its deadline (`WorkRequests.Once`, `HistoryRequests.written`), not when a later read or
  the final grant fails (any exception, the selection's change too), not once the component
  switched configuration (the browser keeps such an answer off the chart it shows now). An
  acknowledgement says only what may be told whatever the grant is then: a saved chart by its id
  alone (a delete with the revision and time of that deletion), a star without its count, a note by its id and type (with why a move is not complete).
- **Failures.** A storage or unknown failure is answered with a plain message and a
  reference; its own text is in the gateway log, a platform's `SecurityException` too (the
  module's own refusals, `Errors.Refused`, are told as they are). Of a configuration's problem a chart is told
  why its settings are not valid; anything else (a database's text, another configuration or
  chart table) only as "the gateway page says why" (`Configurations.Active.chartProblem`).

## Ignition 8.3 facts learned here

- A wide history read of several aggregates of one tag (the tag once per aggregate, with
  aliases) gives its columns on 8.3.0 in an order of its own, under the names in the order
  asked for: another order for each tag and each gateway start (measured on the Core
  historian, 2026-12-04: the Count under `min` for one tag, under `avg` for another). 8.3.3
  and 8.3.6 give them as asked (measured over gateway restarts). 8.3.1 and 8.3.2 were not
  measured; `HistoryService` reads each aggregate on its own on every release before 8.3.3,
  and where the version cannot be read.
  On 8.3.0 the Core historian's share of good (PctGood) of a slice with nothing stored is 0
  in a read with other aggregates and has no row at all in a read of its own: unlike 8.3.6, it
  does not say what was held through the slice (measured).
- Validating resource actions (`ResourceActionSet.Builder.withValidatingCreate`,
  `withValidatingModfy`, `withValidatingCopy`, `withValidatingRename`,
  `ResourceAction.ValidationFailure`) arrived in 8.3.2; 8.3.0 and 8.3.1 have only
  `create`, `modify`, `copy` and `rename` taking a `ResourceAction`, which the
  `DefaultResourceActions` implement (checked in the SDK jars 8.3.0 to 8.3.6).
  2027 (SDK 2027.2.0-beta3, checked in its jar) no longer has
  `ResourceAction.ValidationFailure`: its validating actions answer
  `Optional<ValidationErrors>` (`ValidationErrors.forMessage`, which 8.3.0 and 8.3.6 also
  have, so its presence alone does not tell 2027: `ConfigurationActions` checks for the
  validating actions first; checked in the SDK jars),
  and the modify one is spelt `withValidatingModify`. The records they are given
  (`CreateResources`, `CopyResource`, ...) are unchanged.
- `DBTableSchema` looks a PostgreSQL table and its columns up with the schema pattern `""`
  (the same code in the 8.3.6 and 2027.2.0-beta3 SDKs). The PostgreSQL JDBC driver reads it
  as any schema in 42.7.2 (bundled with 8.3.6) and as none in 42.7.14 (bundled with
  2027.2.0-beta3): there every existing table looks missing and `verifyAndUpdate` fails on
  `CREATE TABLE` (measured on both drivers against the dev database, 2026-12-06).
  `SchemaSetup` no longer lets it look (`TableClaims.columnsOf` reads the connection's own schema,
  `getSchema()`, escaped for LIKE, or its own catalog where it names no schema), so a table of that
  name in another schema (such as `archive.pcu_chart`) or another MySQL database is not taken for the
  module's.
- `DBTableSchema.verifyAndUpdate` adds every missing column in one statement
  (`DefaultDBTranslator.getAlterCommand`: `ALTER TABLE t ADD COLUMN a ..., ADD COLUMN b ...`),
  which SQLite refuses (8.3.6, read in the bytecode and reproduced in `SchemaUpgradeTest`). The
  platform's SQLITE and DB2 translators have an empty `primaryKeyDef`, so their tables have no primary
  key; the GENERIC translator an empty `textType`, so its `Text` columns are `VARCHAR(255)`, DB2's is
  `CLOB(65536)` and MySQL's `TEXT` (8.3.6, printed from `createForVendor`).
  `DbTranslatorResource.Companion.createForVendor(DatabaseVendor)` builds the platform's own
  translators (the tests use it; the gateway's are the `database-translator` resources).
- `DBTableSchema.refreshTableState` passes the table name to `getTables` and `getColumns` as a pattern,
  its `_` a wildcard, and takes every row: the check of `pcu_chart` took the columns of `pcu1chart`
  (8.3.6, reproduced in `SchemaUpgradeTest`). `SchemaSetup` reads them itself
  (`TableClaims.columnsOf`: escaped, each row's table compared exactly, the connection's own schema, or
  its own catalog where it names no schema, never outside it).
- A tall raw history read on 2027.2.0-beta3 fills the `quality` column from another column of
  its query: a value stored bad came back with a good column, its own cell quality (the
  value's entry in the writer's qualities) bad. `HistoryService.rowQuality` takes the worse of
  the two (measured on the Core historian, 2026-12-06; 8.3 gives both alike).
- The create wizard of the gateway library (`useMountExtensionPointForm`) on 2027 starts from
  the form schema's defaults with the page's `formDefaults` and the values already in the form
  merged over them, and keeps Create disabled while they fail the schema; 8.3.6 starts from the
  page's defaults only. The gateway's defaults have the limits (`maxPens`, `maxRangeDays`,
  `maxExportPoints`) null, which the schema refuses ("cannot be null"), so the page passes them
  as empty text (`withEmptyLimits`; read in both `IgnitionGatewayLib.js` and measured,
  2026-12-06).
- On 2027 a toast covers the wizard's Create button, and behind the wizard the toasts are
  hidden from role queries: the e2e closes them by `[aria-label="close-toast-button"]`. The
  Duplicate dialog has the collection after the name, so its name is found by `name="name"`.
- The 2027.2.0-beta3 Core historian gives no share of good (null, marked `Bad_Stale`) for a
  slice with nothing stored, where 8.3.6 gives 0 when a bad value was held through it. That
  slice is then one of `WideWriter.held`, told by the stored values (`HistoryService.held`), as
  where shares may be missing (measured, 2026-12-06: a fault's bad sample late in a slice of
  good ones read as a gap, not bad, in a month view 1400 px wide).
- The 2027.2.0-beta3 Core historian marks every aggregate of a slice whose stored values are
  all bad `Bad_Failure`, its Count too, beside a share of good weighed by time (measured,
  2026-12-07: the fault's one bad sample, 45.8 s into a slice after a good value, gave mean,
  minimum, maximum and Count `Bad_Failure` and a share of 0.033); 8.3.6 gives them good. Such a
  slice is a gap from its start, so a range ending during a held fault ended up to a slice before
  it. When it is the last slice, `HistoryService.badFrom` reads it raw and moves the gap to the
  first of the bad values it ends on (its start where a bad value was held into it).
- The file secret provider (`FileSecretProvider`) is in 8.3.6, 8.3.8 and 8.3.10,
  not in 8.3.0 to 8.3.4 (checked in the gateway jars of the Docker images; there is
  no 8.3.5 image): those only have the internal and remote providers, so the dev
  seed embeds the database password,
  encrypted by the gateway (`POST /data/api/v1/encryption/encrypt` from a
  signed-in admin session, `ops/encrypt-secret.cjs`).
- The gateway web UI only renders native pages for platform categories: its
  router maps a nav mount to `PLATFORM_COMPONENTS` (ServicesConnectionsPage and
  so on, each bound to its own resource type, given only `baseApi`). A category
  `mount(path, new ExtensionPointResourceForm(...))` gets no route at all (Page
  Not Found: the router only routes a category mount with a `componentId`); as a
  page mount it shows "Web UI Component type not found". That form is a step of
  the extension point wizard, not a page. Tried on 8.3.6.
- What IA's modules do instead, and this module now does: a SystemJS page that
  uses `@inductiveautomation/ignition-gateway-lib` (in the import map, with
  `@hookform/resolvers/yup`). The gateway serves its own app and the modules'
  bundles with source maps (`/res/<alias>/js/web-ui/*.js.map`), and
  `gateway-api-web-8.3.6.jar` holds the library's; read them for props.
- A resource type gets the platform's REST API (`/data/api/v1/resources/list/<module>/<type>`,
  create, modify, rename, copy, delete) only when its `ResourceTypeMeta` has a
  route delegate and is registered with
  `context.getConfigurationManager().getResourceTypeMetaRegistry().register(META)`.
  The list returns each item's `healthchecks.<alias>.result` (`healthy`,
  `message`, `details`) from the type's `ResourceStatusDelegate`.
- `SchemaUtil.fromType` leaves out a `List<String>` component unless it has
  `@ListType(String.class)`. `GeneratedForm` has no list input and validates no
  arrays: edit a list as text (a Gson adapter reads text or an array).
- A `ResourceValidator` (`buildValidator`) also runs when a stored resource is
  read: one that fails is dropped from the handler. Check before storing with
  `buildActionSet(a -> a.withValidatingCreate(...).withValidatingModfy(...))`
  instead; the message comes back as the page's error toast.
- `NamedResourceHandler.modify` writes onto the revision it finds when it writes, so a change
  built from an older read overwrites an edit saved meanwhile. A push of
  `ChangeOperation.newModifyOp(resource, signature)` with the signature the change was built
  from is refused when the stored resource moved on: a plain `PushException` ("MODIFY illegal:
  signature mismatch"), not `PushConflictException` (8.3.6, checked).
- A resource whose config.json the codec cannot decode is left out of the handler (the platform
  logs "Error deserializing resource" at warn) but still listed by the resource API, which asks the
  status delegate for it by name. `POST /data/api/v1/scan/config` reads files changed on disk;
  `POST /data/api/v1/resources/rename/<module>/<type>/<name>` with `{name}` renames (8.3.6).
- A configuration resource's stable identity is its `uuid` attribute (`ResourceUtil.getUuid`): the
  platform's create (resource API, `NamedResourceHandler.create`) writes a random one, its rename
  (a delete and a create from `toBuilder()`) and modify keep it, its copy writes a new one. A
  resource written by hand has none, and a folder copied by hand keeps it (8.3.6, read in the
  jars and checked). The copy endpoint is `POST /data/api/v1/resources/copy?resourceType=&signature=&fromName=&toName=&toCollection=`.
- `NamedResourceHandler.getResources()` hands over only enabled resources;
  `context.getConfigurationManager().getResources(type)` lists them all.
- The platform keeps a resource's description in `resource.json`'s own
  `description` (`ResourceBuilder.setDocumentation`), not in an attribute.
- The edit drawer fetches the resource again and syncs its form with it
  (`useForm({values})`), after the form's own defaults: convert values in the
  form once that has arrived.
- The design system's `SelectInput` shows an empty value as a grey "Select";
  its selects are comboboxes (click, then the option), not native selects.
- A gateway web UI page mounted at `/path/*` gets every route below it (the
  app's router uses the mount URL as is).
- `system.historian.storeAnnotations(paths, starts, ends, types, data)` returns
  one QualityCode, not a list. The Core historian stores annotations through
  store and forward, so a read right after the write can miss it for a moment.
- `TagHistoryManager.storeAnnotations` stores an annotation as a new one, also one with the
  storage id of a stored note, unless it is deleted or marked as updated (`Annotation.Builder
  .lastUpdated`); the Core historian then lists both. Its update (by storage id) changes only the
  type and the text, never the start or end; the TimescaleDB historian upserts by id either way
  (8.3.6, read in the Historian module and the TimescaleDB historian's source).
- `system.util.getModules()` reports a running module's State as `ACTIVE`.
- Perspective's sign-in (the login action, through the identity provider) loads the page again on
  its path without the address's fragment, and takes the session's views down after `beforeunload`
  and before `pagehide`; the tab's `sessionStorage` is kept. A project change (a Designer save, a
  scan of changed files) loads the views again in the same page, the fragment kept (8.3.6, measured).
- A module install or upgrade (Modules page, or `/data/api/v1/modules/upload` then `install`) and
  a module's disable or enable (`toggle-state`) take effect only at the next gateway start: the
  running module stays as it was and the page says "Gateway Restart Required" (8.3.6, checked).
  So a hook's `setup()` never runs twice in one JVM.
- A sign-in through the internal user source typed in other letters (`ALICE`) gives the session
  the username as stored (`alice`), so a chart's owner key stays the same (8.3.6, checked).
- An unsigned module in the Docker image is accepted with the
  `ACCEPT_MODULE_CERTS` environment variable (its id) plus
  `-Dignition.allowunsignedmodules=true`; the licence still goes in modules.json.

- A network drop in Chromium (Playwright `context.setOffline`, 25 s) keeps the
  Perspective websocket open; component events the gateway fired meanwhile
  arrive all at once on reconnect, in order, none lost. Checked on 8.3.6.
- A tag's read permissions (8.3.6, checked): a tag read under a `SecurityContext` whose levels do
  not meet them answers `Bad_AccessDenied` ("Insufficient Read Permissions") for the value and every
  property; `TagManager.readAsync(paths)` without a context uses the empty context, so it is refused
  too, and `SecurityContext.systemContext()` reads everything. `browseAsync` lists such a tag under
  every context. A subscription delivers `Bad_AccessDenied` unless the listener's
  `getSecurityContext()` meets them (the default does not). The historian reads and annotations
  (`TagHistoryManager`) check nothing. A Perspective session's levels are
  `getWebAuthStatus().getSecurityLevels()`, made a context with `SecurityContext.fromSecurityLevels`
  as Perspective's own tag browse tree does. A property the provider answers from the tag's
  configuration (`name`, `tagType`, `dataType`, `enabled`, `valueSource`) is Good whatever the
  value is: an OPC tag whose item is not there (value `Error`), a disabled tag (`Bad_Disabled`), an
  expression error (`Error_TypeConversion`); a tag or a provider that is not there answers
  `Bad_NotFound` for every property; a remote tag provider whose gateway is not connected
  answers `Bad_NotConnected` ("Remote tag provider '<gateway>/<provider>' is unavailable.") for the
  value and every property, under every context, the system's too (8.3.6, measured; the remote
  provider's `provUnavailable` in `RemoteTagProvider`). A tag's Read Permissions are stored as
  `{"type": "AnyOf", "securityLevels": [{"name": "Authenticated", "children": [{"name": "Roles",
  "children": [{"name": "Operator", "children": []}]}]}]}`.
- The Designer saves a view from its browser: each component's props as they are there
  (`DesignerComponentStore.exportPropertyTreeForSave`, every prop but one configured not persistent,
  pruned against the defaults), so a prop a component writes as it shows (also in design mode, where
  it is mounted too; preview mounts it again) is saved with the view (8.3.6, read in the
  `PerspectiveDesigner` bundle).
- Read a component's property tree only on the session's execution queue
  (`session.queue().runOrSubmit`). From other threads the read fails.
- `system.tag.storeTagHistory` does not reach the 8.3 Core historian; use
  `system.historian.storeDataPoints(paths, values, dates, qualityCodes)` with
  integer quality codes.
- A Core historian seeded as a file needs a store-and-forward engine of the same
  name (`ignition/store-and-forward-engine/<name>`).
- The Core historian returns no bounding value before a raw range; the gateway
  looks up the last earlier value itself (`HistoryService.withPrior`).
- Stopping a history read from the writer (any exception from `write`) makes the
  platform log "Error executing historical tag read": a writer never throws, it
  drains (`HistoryService.Writer`). The Core historian's `queryHistory` writes every
  row on the caller's thread and returns when done, so interrupting that thread
  interrupts the read.
- `TagHistoryManager.queryHistory(params, writer)` has no timeout and no cancel, and
  `TagHistoryQueryParams` holds neither (8.3.6, checked in the jars): a read ends when its
  historian ends it, or by an exception from the writer or an interrupt, both logged as
  errors by the platform.
- A history path made with `QualifiedPathUtils.toPathFromHistoricalString("[default]Plant/Flow")`
  is `histprov:default:/tag:Plant/Flow`: the tag provider in a historian's place. With no historian
  of that name the platform finds the tag's own historian; with one (a tag provider `Timescale`
  beside the historian `Timescale`), it reads that historian, and the TimescaleDB historian then
  answers with the history of a tag of that path in any provider. `prov:Timescale:/tag:Plant/Flow`
  (`QualifiedPath.Builder().setProvider(..).setTag(..)`) reads the provider's own tag from the
  historian it names, on the Core and the TimescaleDB historian alike (8.3.6, checked). A bracket
  `[gw:System]` is a path of another kind.
- PctGood: the Core historian gives a fraction weighed by time (0.0099997 for one good sample in a
  hundred stored evenly, 0.99999972 for an hour of only good ones), the TimescaleDB historian a
  percentage by sample (1.0 for one good in a hundred, 0.1 for one in a thousand, 100.0 for all),
  and its Sum, Minimum, Maximum and Average count bad samples too (8.3.6, checked).
- The TimescaleDB historian (its source): Count and PctGood of a slice from the stored values,
  a sample good when its `dataintegrity` (the full QualityCode) is 192 or more: Good_Unspecified (0)
  and the other Good codes below 192 are not counted, an Uncertain one is (a slice of only bad
  samples gives Count 0 and PctGood 0 beside a Sum and an Average of them, and a slice with nothing
  stored no row at all, its Count's too, so a range with nothing stored has no Count row, 8.3.6,
  measured; through `TagHistoryManager` a read of the Count alone gets a row for every slice all
  the same, one the historian gave no row for with no value and `Bad_NotFound`, a slice of only
  bad samples `0.0` Good, and a value stored at the read's end itself is left out of its Count,
  while a raw read includes it, 8.3.6, measured);
  Sum, Minimum, Maximum and Average of a slice of 5 minutes or more from its rollups (5-minute
  buckets under an hour, hours above), on UTC, each in the slice its start falls in, the slices
  starting at the read's start, and a rollup starting at the read's end as one slice more. A
  rollup holds new values in real time, but one stored late into a refreshed bucket only after
  the next refresh (every 5 minutes, every hour).
- The Core historian aggregates an analog tag (deadband style Analog, or Auto on a number) per slice
  in windows on whole multiples of the slice's length since 1970 (UTC), whatever the read's start:
  Sum, Minimum, Maximum and SimpleAverage. The first window is cut at the read's start, the
  k-th is given in the k-th row (stamped with the read's own k-th slice), so the last falls off. Its
  Count, and every aggregate of a tag with deadband style Discrete, follow the read's own slices
  (8.3.6, measured with a value a second over 31 days). A slice starting on its own grid is the same
  window both ways (`HistorianType.alignedSlice`).
- The Core historian's Count counts every sample, bad ones too (ten bad samples: Count 10, Sum of
  them all), and a slice with nothing stored gives Count 0 beside numbers of no meaning (Sum 5075,
  Minimum 505, SimpleAverage 507.5, all Good) with a share of good from the value held through it
  (8.3.6, measured).
- A Core historian Count of [start, end] leaves a value stored at `end` itself out (the raw read
  has it), and counts a value on a slice's start in that slice only: 61 values a minute apart from
  `start` to `end`, an hour, gave a Count of 60 in one slice and 60 summed over 60 slices of a
  minute, 12 of five or 7 of their own length (8.3.6, measured 2026-12-11).
- `system.historian.storeDataPoints` stores a Good_Unspecified (0) quality as Good (192), on the
  Core and the TimescaleDB historian alike (8.3.6, measured): a value below 192 reaches the
  TimescaleDB historian's table only by another route.
- A String expression tag added by `system.tag.configure(..., "m")` into a folder of existing
  tags, its history stored at once with `system.historian.storeDataPoints`, had its raw history
  read by the Core historian as numbers until the gateway restarted ("Error trying to coerce
  'Running' to a number" in `TallHistoryWriter`, every raw read of it failing), on 8.3.3 and 8.3.6
  in a fresh container (measured, 2026-12-10, three of three first runs; the cause inside the
  historian not found). Made in the same `configure` as the other demo tags and backfilled with
  them, as `Line1/Mode` always was, it reads as text: the sample makes `Line2/PumpStatus` so.
- The Core historian gives a String tag's Count as text (`"4"`) and an empty
  slice's Count as no value with `Bad_NotFound`.
- What a tag stores (8.3.6, checked): sample mode Periodic with a historical
  deadband of 0 stores every sample, also an unchanged value; with a deadband (the
  default 0.01, also for Boolean and String tags) an unchanged value is stored once.
  `historyMaxAge` (Max Time Between Samples) stores at least that often. Nothing a
  historian returns tells a time nothing was stored (gateway down) from a value that
  held: the Core historian gives Count 0 and a share of good of about 1 for both.
- While the trial has expired the Core historian stores nothing ("Failed to store")
  and reads return `Bad_TrialExpired`: the demo's history then has a gap.
- Perspective's login action needs an identity provider on the project
  (`ignition/global-props`); the Perspective `idp` property `"default"` did not
  match, `null` (use the project's) did.
- Perspective 8.3 runs React 18; the component is a React 16-style class
  component, which works unchanged.
- The database and the local alarm journals (`JournalQuery`, `EdgeJournalQuery`) put an
  `AlarmFilter` of `EVENTUUID` (one id, `StringCondition` Equal: `eventid = ?`), `SOURCE`
  (`source LIKE`), `DISPPATH`, `PRIORITY` and `EVENTTIME` in their SQL, ordered by `eventtime`;
  any other condition (`LAST_STATE`, the transition) is tested on each event after the whole
  result was read. `AlarmManager.queryJournal` returns its whole result as a list and takes no row
  limit (8.3.6, read in the jars).
- The 2-hour trial is not reset by a gateway restart. Once it has expired, the
  gateway home page shows a Reset Trial button (as admin) that starts a new one.
