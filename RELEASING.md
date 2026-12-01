# Releasing

Changes reach `main` through pull requests; CI (**Build & test** and **E2E**)
must pass. Releases are driven by a git tag `vX.Y.Z`.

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
   - builds and **signs** the `.modl` (which carries `license.html`, the
     install-time EULA) and checks the signature is there;
   - zips `sample/project` as `PowerChart-Ultra-Sample-Project-X.Y.Z.zip`, without the
     views and pages only the e2e suite uses (`ops/sample-zip.py`);
   - creates a draft GitHub Release named after the tag with the signed `.modl`,
     the sample project ZIP and the changelog section as notes, then publishes it.
     A tag whose version has no section (or an empty one) in `CHANGELOG.md`, or
     whose notes pass 120,000 characters (GitHub takes at most 125,000), stops the
     workflow before anything is published (`ops/changelog-notes.py`).

The tag should point at a commit on `main` that passed CI; the release build
signs the artifact rather than running the e2e gateway again.

A manual run (Actions > Release > Run workflow) builds and signs and uploads the
`.modl` as a workflow artifact, and never publishes, whatever it is given: the
way to check the signing secrets. Only a pushed tag that is exactly `vX.Y.Z`
publishes; any other push stops the workflow before it builds.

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
