> [!WARNING]
> **Beta build, not for production.** This module is built against the Ignition
> `@SDK@` SDK and only targets Ignition 2027 beta gateways. Inductive Automation
> says not to upgrade production gateways to 2027 before its final release.

**Installing it.** Use this file only on an Ignition `@SDK@` gateway. Ignition
gates modules on the year version, so it refuses this build on 8.3, and 8.3 builds
of this module on 2027. For 8.3, use the [latest release](https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module/releases/latest).

**Later Ignition betas.** It may stop working on a later 2027 beta, since the
platform can still change. Each Ignition beta gets its own build here.

**What was tested.** The automated end-to-end suite ran on this Ignition beta with
the sample project, on the Core historian. The Mustry TimescaleDB historian has no
2027 build yet, so its part of the suite did not run.

Please report problems as a GitHub issue and name your Ignition version.
