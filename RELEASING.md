# Releasing

Changes reach `main` through pull requests. Wait for **Build & test**, **E2E (Playwright)**
and **E2E (Playwright, Ignition 8.3.3)**. Both browser checks require every shard on
both gateways. Each shard starts its own stack with the same dev-signed 8.3 module.
The Release workflow builds and signs from the tagged source with its own keys.

For a new release section in `CHANGELOG.md` alone, CI checks the notes with the release
extractor and can reuse successful CI on the exact `main` base. A merge push can also
reuse a successful pull request run when the assembled Git tree and base commit match.
The checks keep their names in either case. Missing or ambiguous evidence means a full
run. Use **Actions > CI > Run workflow** to request a full 8.3 run.

## Cutting a release

1. **Update the changelog** in a normal pull request: rename `## [Unreleased]`
   to `## [X.Y.Z] - YYYY-MM-DD` and add a fresh empty `## [Unreleased]` above it.
2. **Tag the merge commit and push the tag:**
   ```bash
   git switch main && git pull
   git tag -a v0.1.0 -m "v0.1.0"
   git push origin v0.1.0
   ```
3. The **Release** workflow (`.github/workflows/release.yml`) then:
   - derives the module version from the tag (`v0.1.0` gives `0.1.0`). Plain
     `x.y.z` tags only: Ignition's `module.xml` version parser is numeric, so a
     prerelease suffix would make a module the gateway rejects;
   - stops if the version is not higher than every published release, beta
     prereleases included (`ops/check-release-version.sh`), so two different
     builds never carry the same number;
   - builds and **signs** the `.modl` (which carries `license.html`, the
     install-time EULA) and checks the signature is there;
   - zips `sample/project` as `PowerChart-Ultra-Sample-Project-X.Y.Z.zip`, without the
     views and pages only the e2e suite uses (`ops/sample-zip.py`);
   - builds the user manual from `docs/manual/` in a job of its own, as a PDF
     and as an archive of its pages that mustrysolutions.com/docs/ takes from the
     newest release. A broken link in the manual stops the release; the Manual
     check on pull requests catches it first;
   - creates a draft GitHub Release named after the tag with the signed `.modl`,
     the sample project ZIP, the manual's PDF and pages archive, and the
     changelog section as notes, then publishes it.
     A tag whose version has no section (or an empty one) in `CHANGELOG.md`, or
     whose notes pass 120,000 characters (GitHub takes at most 125,000), stops the
     workflow before anything is published (`ops/changelog-notes.py`).

The tag should point at a commit on `main` that passed CI; the release build
signs the artifact rather than running the e2e gateway again.

A manual run (Actions > Release > Run workflow) builds and signs and uploads the
`.modl` as a workflow artifact, and never publishes, whatever it is given: the
way to check the signing secrets (`x.y.z-ignition<sdk>` builds a beta one). Only a
pushed tag that is exactly `vX.Y.Z`, or a beta build's `vX.Y.Z-ignition<sdk>` (below),
publishes; any other push stops the workflow before it builds.

## Fixing the manual between releases

A fix to `docs/manual/` alone reaches the website without a release: after it
is merged, run **Update docs** (Actions > Update docs > Run workflow, on main).
It replaces the pages archive on the newest release, and refuses when the
module's code or changelog has changed since, because main's manual could then
describe unreleased work. A successful run also updates the GitHub Pages site,
until its address redirects to the website. The release's PDF keeps its text
until the next release.

## Beta builds for a future Ignition version

While an Ignition line is in beta (now: 2027), its builds ship as GitHub
**prereleases**, separate from normal releases. Ignition gates modules on the
year version, so the same `.modl` cannot load on both 8.3 and 2027.

To publish one:

1. Pick a commit on `main` where **E2E Ignition 2027 beta (advisory)** passed.
   **Ignition 2027 beta** runs nightly on `main` at 02:23 UTC. For a new commit, use
   **Actions > Ignition 2027 beta > Run workflow** on `main` and verify the run's SHA.
   A successful 8.3 run alone does not qualify a commit. The workflow stops if
   the commit is not on `main`, if the job did not pass, if the tag's SDK is not the
   one in `ops/ignition-2027.env`, or if `X.Y.Z` is not higher than every published
   release, normal or beta. If you tagged before the job finished, wait for it, then
   re-run the failed Release run: the tag does not need replacing.
2. Tag that commit `vX.Y.Z-ignition<sdk>`, with `X.Y.Z` the next patch after the
   highest published release (after `v1.1.1`: `1.1.2`), and push the tag:
   ```bash
   git tag -a v1.1.2-ignition2027.2.0-beta3 -m "1.1.2 for Ignition 2027.2.0-beta3"
   git push origin v1.1.2-ignition2027.2.0-beta3
   ```

The Release workflow reads the SDK from the tag, builds and signs on Java 25, and:

- checks that the beta label reached the file and module names and that `module.xml`
  carries the plain version,
- publishes a prerelease that never becomes "latest", named
  `BETA for Ignition <sdk>: X.Y.Z`, with the notes from `ops/beta-release-notes.md`
  (no CHANGELOG section needed) and the sample project ZIP,
- names the file `PowerChart-Ultra-ignition-<sdk>.modl` and the module
  `PowerChart Ultra (BETA for Ignition <sdk>)`, with minimum Ignition version
  `<year>.<x>.<y>` of the SDK,
- stamps the plain module version `X.Y.Z`. A fourth field (`X.Y.Z.<beta>`)
  would sort above the final `X.Y.Z`, so moving a gateway from the beta build
  to the final 2027 build of that release would be a downgrade.

Normal releases and beta builds share one rising sequence of numbers: the next
normal release after a beta build `1.1.2` is `1.1.3` or higher (the Release
workflow refuses a lower or equal one, normal or beta), and a release can skip
numbers that beta builds used.

When Inductive Automation ships a new beta, change the image and SDK in
`ops/ignition-2027.env` in a pull request. After merge, run the advisory workflow
on `main` or wait for the nightly run. Publish from the exact commit where it passed.
A beta build may not survive a later Ignition beta.

**When 2027 is released:** build on the final SDK, give that build a higher
`X.Y.Z` than the last published beta build, make the 2027 job a required check,
and have the normal `vX.Y.Z` release publish both `.modl` files. That last step
is not implemented yet because the final SDK does not exist.

## Signing secrets

Signing runs only in the Release workflow, from repository secrets (Settings >
Secrets and variables > Actions):

| Secret | What |
|---|---|
| `SIGNING_KEYSTORE_B64` | Base64 of the signing keystore (`.p12`/`.jks`) |
| `SIGNING_CERT_B64` | Base64 of the certificate chain (`.pem`) |
| `SIGNING_KEYSTORE_PASSWORD` | Keystore password |
| `SIGNING_CERT_ALIAS` | Key alias inside the keystore |
| `SIGNING_CERT_PASSWORD` | Key password |

If any is missing, the release fails with a message naming them. Signing
material is never committed; the dev keystore under `ops/signing/` (git-ignored,
self-signed, made by `ops/lib.sh`) is for the dev gateway only.

## Local builds

`./gradlew build` gives version `0.1.0-SNAPSHOT` (module.xml `0.1.0`), unsigned.
`ops/setup.sh` and `ops/deploy.sh` sign with the dev keystore for the local
gateway.

## Licence file

Never edit or reformat `license.html` once released: Ignition remembers EULA
acceptance by its checksum, so any change asks every gateway to accept it again.
