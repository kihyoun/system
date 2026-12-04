# Prepare an Ubuntu host

For a fresh Ubuntu 24.04 or 26.04 LTS amd64 host, the [one-command Quickstart](docs/QUICKSTART.md)
selects an accepted public release and delegates to these native tools. It requires
8 GiB RAM, 40 GiB free disk, curl and administrator access.
Existing installations, DNS/HTTPS and recovery use the explicit paths below.

## Install a tested public release

For an end-user installation, use a reviewed **complete controller** image and
its matching Wizard web image from public Docker Hub repositories. The controller
is built from `apps/bootstrapper/Dockerfile.controller`, including Sync and the lifecycle tools. The
smaller runtime base built from `apps/bootstrapper/Dockerfile.runtime` is not a bootable
controller and must not be substituted for it.

Choose a release's exact System source revision and both immutable image
references, each ending in `@sha256:...`. The publisher's release evidence binds
the source revision/tree, pinned Wizard revision and both image IDs to those
references. Obtain them from the versioned public metadata in [GitHub Releases](https://github.com/kihyoun/system/releases),
following [the release verification procedure](docs/RELEASES.md), or your own successful publication output. A CI job artifact is not automatically a publicly
accessible download; do not make first startup depend on access to a private
GitLab instance.

Attempt tags such as `sha-<full-System-commit>-job-<candidate-job-id>` and optional
protected version tags such as `v1.2.3` make images discoverable. The candidate job
is included because its ownership label changes the image digest: a later build
of the same commit is a separate tested attempt. A published version alias is
never reassigned to another attempt. Install by the recorded digest rather
than assuming a tag, including `latest`, is immutable. Public pulls need no Docker
Hub account; anonymous rate limits and availability of Docker Hub still apply.
The declared public release targets `linux/amd64`; it does not establish ARM64
support for the complete platform.
No image contains your private main configuration, service databases or Seed.
The public release receipt binds the two project images; it does not pin every
third-party service. Review the native GitLab, Runner and NGINX image selections
for your deployment separately.

Host preparation still installs Docker Engine/Compose from Ubuntu/Docker APT
repositories. Using release images removes controller/Wizard source builds and
Alpine package resolution from the new host; it does not remove host dependencies,
GitLab's first initialization or the requirement to maintain build inputs in CI.
See the complete [local](docs/HANDBOOK.md#0-getting-started) or
[domain/HTTPS](docs/HANDBOOK.md#public-server-own-domain-and-https) walkthrough.

## Prepare host dependencies

Prepare the runtime below, then run the native host installer from a local checkout on Ubuntu (including Ubuntu in
WSL2 with systemd enabled). It installs Docker Engine from Docker's APT
repository, Buildx and the Compose plugin, starts Docker and runs `hello-world`.
It does not upgrade unrelated operating-system packages.

```bash
SYSTEM_REVISION='REPLACE_WITH_40_CHARACTER_RELEASE_COMMIT'
git clone https://github.com/kihyoun/system.git
cd system
git checkout --detach "$SYSTEM_REVISION"
git submodule update --init --recursive
CONTROLLER_RELEASE='docker.io/your-namespace/system@sha256:REPLACE_WITH_64_HEX_DIGEST'
WIZARD_RELEASE='docker.io/your-namespace/wizard@sha256:REPLACE_WITH_64_HEX_DIGEST'
# After preparing the runtime below:
sudo system-bootstrapper host-bootstrap install-host --checkout "$PWD"
```

The installer provides a `docker-compose` adapter for native lifecycle services.
It uses `docker compose --compatibility` to preserve their expected
underscore-separated container names. Service configuration, persistence and
platform acceptance are separate steps.

## Prepare the host operations runtime

Host CLI `start` and `stop`, `system-bootstrapper persistence --checkout "$PWD"`, the release installer
and replacement/restore tools require Node and the compiled Bootstrapper package **before**
their first call. Installing Docker alone, or passing `--install-host` to an
initializer, does not prepare this runtime. Choose one preparation path below;
complete it before the Boot section or a recovery procedure.

Fresh Quickstart installs nvm **0.41.0** from the pinned upstream commit and
verifies its script checksum, then uses nvm to install Node **24.22.0**. It keeps
this dedicated root-owned installation under `/opt/system-bootstrapper-runtime`;
existing user nvm installations, default versions and shell profiles are preserved.
The exact Node archive checksum is verified after nvm's download verification.
Quickstart verifies the accepted release's bundled npm CLI tarball and installs it
offline with lifecycle scripts disabled. It copies those compiled operations and
bundled dependencies and policy assets into the accepted checkout without rebuilding them.

For the explicit fresh installation path, check out the reviewed release, and verify its public metadata through the [release guide](docs/RELEASES.md).
Then prepare the runtime before invoking any host lifecycle, persistence or installation entry:

```sh
SYSTEM_RELEASE_TAG='vMAJOR.MINOR.PATCH' # Exact reviewed public release
sudo bash infrastructure/quickstart/quickstart.sh --runtime-only "$SYSTEM_RELEASE_TAG"
sudo system-bootstrapper host-bootstrap prepare-checkout-runtime --checkout "$PWD" \
  --metadata /opt/system-bootstrapper-runtime/accepted-release.json \
  --artifact /opt/system-bootstrapper-runtime/accepted-cli.tgz
```

The command verifies the accepted CLI archive and the selected source commit and Wizard tree. Keep the dedicated Node runtime and the prepared `apps/bootstrapper` directory with that checkout for offline recovery. Use the installed `system-bootstrapper` command for host operations. For an earlier release, follow the preparation commands in its own checkout.

### Stage 2.2.0 while 2.1.1 is running

Review the published [v2.2.0 release](https://github.com/kihyoun/system/releases/tag/v2.2.0).
Set `TARGET_TAG=v2.2.0` in the
[CLI staging commands below](#stage-211-while-210-is-running).
Before planning, verify that the CLI reports 2.2.0 and
the running Controller still reports 2.1.1.

### Stage 2.1.1 while 2.1.0 is running

On an official 2.1.0 installation, review the exact published
[v2.1.1 release](https://github.com/kihyoun/system/releases/tag/v2.1.1) and
run the following in a root login shell. The installed launcher can stage and
select the verified public CLI package while the Controller and Wizard remain
on their current images.

```sh
set -e
umask 077
TARGET_TAG=v2.1.1
system-bootstrapper self-update status
system-bootstrapper self-update install "$TARGET_TAG"
system-bootstrapper --version
system-bootstrapper runtime-version

CLI_RELEASE="/opt/system-bootstrapper-cli-releases/$TARGET_TAG"
A_NODE=/opt/system-bootstrapper-runtime/bin/node
TARGET_CLI="$CLI_RELEASE/cli/node_modules/@systembootstrapper/cli/dist/cli/main.js"
STAGE=$(mktemp -d "/opt/system-bootstrapper-upgrade-$TARGET_TAG.XXXXXXXX")
TARGET_CHECKOUT="$STAGE/source"
printf 'Upgrade staging directory %s\n' "$STAGE"

git -c core.hooksPath=/dev/null clone --no-checkout https://github.com/kihyoun/system.git "$TARGET_CHECKOUT"
git -C "$TARGET_CHECKOUT" -c core.hooksPath=/dev/null checkout --detach "$TARGET_TAG"
"$A_NODE" "$TARGET_CLI" host-bootstrap prepare-checkout-runtime --checkout "$TARGET_CHECKOUT" \
  --metadata "$CLI_RELEASE/accepted-release.json" --artifact "$CLI_RELEASE/accepted-cli.tgz"
```

Check that the CLI reports 2.1.1 and the running Controller still reports
2.1.0 before planning. The preparation command verifies the source commit,
root tree, Wizard tree and exact CLI archive before preparing the checkout.
Keep the printed stage path, the versioned CLI runtime, and the previous
runtime available through [guided upgrade and recovery](docs/RELEASES.md#guided-native-upgrade).
After reopening the root shell, set `STAGE` to the printed path and restore
the `A_NODE`, `TARGET_CLI` and `TARGET_CHECKOUT` assignments from the example.

If CLI selection is interrupted, inspect `self-update status` and reconcile
with `self-update recover`. Use `self-update rollback` to select the previous
verified CLI. If the launcher cannot start, invoke the same recovery action
with the verified Node executable and the absolute entry point of a retained
CLI runtime that supports self-update.
Restore the Controller and Wizard through the guided paired recovery procedure
using the retained target CLI and the approved plan.

### Stage 2.1.0 while 2.0.1 is running

Use this procedure for an existing official 2.0.1 installation. Its launcher
has no self-update command. Quickstart requires an empty runtime location and
launcher path. Stage the target CLI and checkout separately so the running
platform and installed 2.0.1 launcher remain available throughout preparation.

After reviewing the exact [v2.1.0 release](https://github.com/kihyoun/system/releases/tag/v2.1.0),
run the commands below in a root login shell with `curl`, `git`, `jq`, and
`openssl` available. Keep this shell open for the guided upgrade or retain the
printed stage path. If a check fails, stop and diagnose it before using the
staged CLI.

```sh
sudo -i
```

```sh
set -e
umask 077
STAGE=$(mktemp -d /opt/system-bootstrapper-upgrade-2.1.0.XXXXXXXX)
printf 'Upgrade staging directory %s\n' "$STAGE"
cd "$STAGE"

RELEASE_URL=https://github.com/kihyoun/system/releases/download/v2.1.0
METADATA=system-release-v2.1.0.json
ARTIFACT=systembootstrapper-cli-2.1.0.tgz
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --max-time 60 --max-filesize 1048576 \
  --output "$METADATA" "$RELEASE_URL/$METADATA"
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --max-time 60 --max-filesize 1024 \
  --output "$METADATA.sha256" "$RELEASE_URL/$METADATA.sha256"
sha256sum "$METADATA" | cmp - "$METADATA.sha256"
jq -e '
  .format == "system-accepted-release-v1" and .version == "2.1.0" and
  .tag == "v2.1.0" and .platform == "linux/amd64" and
  .acceptance.requiredChecksPassed == true and .acceptance.controllerWizardSameAttempt == true and
  .source.repository == "https://github.com/kihyoun/system.git" and
  .source.sourceLayout == "system-monorepo-v2" and
  .quickstart.cli.format == "system-cli-source-v1" and
  .quickstart.cli.name == "@systembootstrapper/cli" and
  .quickstart.cli.version == .version and
  .quickstart.cli.sourceRevision == .source.revision and .quickstart.cli.sourceTree == .source.tree and
  .quickstart.cli.filename == "systembootstrapper-cli-2.1.0.tgz"
' "$METADATA" >/dev/null

curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --max-time 120 --max-filesize 134217728 \
  --output "$ARTIFACT" "$RELEASE_URL/$ARTIFACT"
test "$(sha256sum "$ARTIFACT" | cut -d ' ' -f 1)" = "$(jq -er '.quickstart.cli.sha256' "$METADATA")"
test "sha512-$(openssl dgst -sha512 -binary "$ARTIFACT" | openssl base64 -A)" = \
  "$(jq -er '.quickstart.cli.integrity' "$METADATA")"

TARGET_CHECKOUT="$STAGE/source"
git -c core.hooksPath=/dev/null clone --no-checkout https://github.com/kihyoun/system.git "$TARGET_CHECKOUT"
git -C "$TARGET_CHECKOUT" -c core.hooksPath=/dev/null checkout --detach v2.1.0
test "$(git -C "$TARGET_CHECKOUT" rev-parse HEAD)" = "$(jq -er '.source.revision' "$METADATA")"
test "$(git -C "$TARGET_CHECKOUT" rev-parse 'HEAD^{tree}')" = "$(jq -er '.source.tree' "$METADATA")"
test "$(git -C "$TARGET_CHECKOUT" rev-parse HEAD:apps/wizard)" = "$(jq -er '.source.wizardSourceTree' "$METADATA")"

A_NODE=/opt/system-bootstrapper-runtime/bin/node
A_NPM=/opt/system-bootstrapper-runtime/bin/npm
mkdir "$STAGE/cli"
env npm_config_cache="$STAGE/npm-cache" npm_config_userconfig="$STAGE/user.npmrc" \
  npm_config_globalconfig="$STAGE/global.npmrc" "$A_NODE" "$A_NPM" install \
  --offline --ignore-scripts --no-audit --no-fund --no-package-lock \
  --prefix "$STAGE/cli" "$STAGE/$ARTIFACT"
TARGET_CLI="$STAGE/cli/node_modules/@systembootstrapper/cli/dist/cli/main.js"
"$A_NODE" "$TARGET_CLI" host-bootstrap prepare-checkout-runtime --checkout "$TARGET_CHECKOUT" \
  --metadata "$STAGE/$METADATA" --artifact "$STAGE/$ARTIFACT"
"$A_NODE" "$TARGET_CLI" --version
system-bootstrapper --version
```

The staged CLI should print `2.1.0` and the installed launcher should still print
`2.0.1`. The offline preparation command checks the staged package against the
archive, binds it to the exact clean checkout, and fills in the checkout's
runtime files. It leaves the running services and their data alone. Keep the
stage and the installed 2.0.1 runtime available through upgrade and recovery.
Use `"$A_NODE" "$TARGET_CLI"` with `--checkout "$TARGET_CHECKOUT"` for the
[guided upgrade and recovery commands](docs/RELEASES.md#guided-native-upgrade).
After reopening the root shell, set `STAGE` to the path printed during staging,
then restore the `A_NODE`, `TARGET_CLI`, and `TARGET_CHECKOUT` assignments above.

### Source development without a prebuilt controller runtime

For a reviewed source checkout, prepare the pinned host runtime and compile
operations before the first source-built startup. This is an online build step,
not recovery of an accepted image. From the repository root, the following uses
a dedicated nvm checkout without changing shell profiles or another nvm install.
Choose a new directory if that path already exists; do not overwrite a retained
runtime. Native Docker/Compose and the host dependencies above must already exist.

```bash
SYSTEM_NVM_DIR="$HOME/.local/share/system-bootstrapper-nvm"
mkdir -p "$(dirname "$SYSTEM_NVM_DIR")"
git clone https://github.com/nvm-sh/nvm.git "$SYSTEM_NVM_DIR"
git -C "$SYSTEM_NVM_DIR" checkout --detach 4e8758a801eea9479b32a904f31093e410ddaba4
(cd "$SYSTEM_NVM_DIR" && printf '%s  nvm.sh\n' e7ffd3d192735da61e5eb04e68f1aca4a293af4cd0000864568d6de7aa8f6fc4 | sha256sum --check)
export NVM_DIR="$SYSTEM_NVM_DIR"
. "$NVM_DIR/nvm.sh" --no-use
test "$(nvm --version)" = 0.41.0
NVM_NODEJS_ORG_MIRROR=https://nodejs.org/dist nvm install --no-progress -b 24.22.0
nvm use 24.22.0
printf '%s  %s\n' cc2f601cee82d9a5a233302fe307abc600727035fd7d2c3a3571755989e95008 "$NVM_DIR/.cache/bin/node-v24.22.0-linux-x64/node-v24.22.0-linux-x64.tar.xz" | sha256sum --check
test "$(node --version)" = v24.22.0
test "$(npm --version)" = 11.19.1
npm --prefix apps/bootstrapper ci --ignore-scripts
npm --prefix apps/bootstrapper run build
npm --prefix apps/bootstrapper link --ignore-scripts
SYSTEM_NODE_BIN="$(dirname "$(command -v node)")"
test -f apps/bootstrapper/dist/modules/host-lifecycle/entry.js
```

After selecting working storage as described under Boot, use this source-build
startup instead of the public-image installer:

```bash
sudo env "PATH=$SYSTEM_NODE_BIN:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
  system-bootstrapper start --checkout "$PWD"
```

Keep `SYSTEM_NODE_BIN` for subsequent `sudo env "PATH=..."` calls to the CLI `stop` command,
`system-bootstrapper persistence --checkout "$PWD"` and other native host commands: sudo normally discards the
interactive nvm PATH. Alternatively use the retained dedicated runtime prepared
by the accepted-image path. A source build still constructs controller/Wizard
images during startup unless an existing accepted release profile disables builds;
it is not permission to rebuild an image required by a recovery receipt.

For offline recovery retain the Node installation and matching checkout with
`dist`, `node_modules` and `assets` before losing the original host.
Restore those verified tools before `system-bootstrapper host-bootstrap initialize` or `system-bootstrapper host-bootstrap recover-volume` checks
storage. If they are absent, prepare compatible reviewed tools separately before
maintenance; neither the stopped platform nor npm availability is a recovery
prerequisite. Preserve the recorded service images and source identities.

## Publish your own public releases

Keep source development, merge review and required candidate checks in GitLab.
Public Docker Hub publication is a distribution step after the applicable
checks; it does not make Docker Hub the development or Production control plane.
The publisher copies the exact accepted complete controller and Wizard image
identities instead of rebuilding a different image after testing.

Configure the System GitLab project's CI variables for your Docker Hub namespace:

| Variable | Value / handling |
| --- | --- |
| `DOCKERHUB_PUBLISH_ENABLED` | Protected variable; `true` opts into public release publication |
| `DOCKERHUB_REPOSITORY` | Protected variable; your public controller repository, for example `your-namespace/system` |
| `DOCKERHUB_WIZARD_REPOSITORY` | Protected variable; your public Wizard repository, for example `your-namespace/wizard` |
| `DOCKERHUB_USER` | Protected and masked publisher identity with write access to those repositories |
| `DOCKERHUB_TOKEN` | Scoped write token; protected and masked, never stored in source |

Create the public repositories and configure protected default-branch/release-tag
rules before enabling publication. Keep publisher credentials unavailable to
untrusted merge-request code. The public release receipt records source and image
identities, not credentials or installation data. Share that receipt or its
source/digest selections through a public release channel if other operators
should install it; publishing container images alone does not publish private
GitLab job artifacts.

Restrict repository writes to the publication identity. Where available, enable
Docker Hub's repository-side immutable tag policy for `sha-*` and `v*` aliases.
CI serializes its publishers and refuses an already conflicting alias, but that
check cannot atomically exclude another external publisher's simultaneous push.
The recorded digest, rather than an alias, remains the installation authority.

## Container host compatibility and logging

Before choosing application database images or planning kernel maintenance, run
the [native host compatibility preflight](docs/HOST_OPERATIONS.md). Containers
share the daemon host kernel and CPU; Ubuntu ABI numbers alone are insufficient.
The same guide defines the bounded Docker logging defaults, configuration backup
contract and verification after deliberate container recreation.

## Local integration test

Select compatible GitLab and Runner releases explicitly. The example below uses
GitLab CE 19.6.1 and Runner 19.6.0, pinned by the security release profile and
disposable integration suite. Do not point a new major version at existing GitLab data without following
GitLab's supported upgrade path.

For the local integration setup, include these optional exports in the complete
private main configuration at `PERSISTENT_DIR/configuration/.docker.env` before
starting GitLab. Do not create a partial main configuration containing only
these options. Inside the controller, `config/system/.docker.env` is a compatibility
link to the saved configuration; the persistent copy takes precedence over
configuration embedded in an image:

```bash
export GITLAB_IMAGE=gitlab/gitlab-ce:19.6.1-ce.0@sha256:d3727f8b1a1ee6de44916bb9113f3dc40339dba2d6a6ad6ef331d0f239004056
export GITLAB_RUNNER_IMAGE=gitlab/gitlab-runner:v19.6.0@sha256:fb454a097fd26ea329b0234d6d82b53ae25f672bd625c278eaaee683a00f2507
export GITLAB_SSH_BIND=127.0.0.1:2222
export GITLAB_REGISTRY_BIND=127.0.0.1:5050
```

Use `gitlab.localhost`, `registry.localhost`, `sync.localhost` and `localhost`
as the respective GitLab, registry, sync and wizard hosts, with domain mode 0
(HTTP) and matching external URLs. Run `sudo system-bootstrapper host-bootstrap prepare-local --checkout "$PWD"`
to add the local hostnames and the Docker HTTP exception for
`registry.localhost:5050`. This helper is opt-in for local tests; production
should use its configured domains and certificates. It preserves other Docker
daemon settings. The port overrides above apply to GitLab SSH and registry,
not to the platform's web listener.

For the managed local GitLab, set the runner count to 1 and leave its token blank:
the bootstrapper creates/reuses the shared pool automatically. Fetch afterwards
loads its runner token. See [the handbook](docs/HANDBOOK.md#2-setting-up-gitlab-runners).
Alternatively, create a runner in GitLab and supply its `glrt-` authentication
token as `GITLAB_RUNNER_TOKEN` with `GITLAB_RUNNER_SCALE=1`.
The registration script also accepts legacy registration tokens and verifies
existing registrations instead of duplicating them.

Copy `tests/registry/registry-smoke.gitlab-ci.yml` into a disposable GitLab project's
`.gitlab-ci.yml` to reproduce the integration test. It uses this platform's
Docker socket runner and covers a single-architecture image without
attestations. The fixture disables BuildKit attestations because affected
Docker/GitLab versions can reject their manifests with `blob unknown to registry`.
See the [GitLab compatibility workaround](https://support.gitlab.com/hc/en-us/articles/29426166749596-Push-to-Container-Registry-Fails-Error-error-from-registry-blob-unknown-to-registry).

Keep tokens and generated `.docker.env` files out of Git. Use the
[disposable integration suite](tests/e2e/README.md) for isolated platform
acceptance rather than running fixture projects against retained user data.

## Boot

Complete [host runtime preparation](#prepare-the-host-operations-runtime) first.

A fresh installation uses local working data at
`/var/lib/system-bootstrapper/platform` on the Ubuntu/WSL system disk. No attached
volume or Seed is required. To choose the layout explicitly, create a private
host selector:

```bash
sudo install -d -m 0700 /etc/system-bootstrapper
sudo tee /etc/system-bootstrapper/persistence.env >/dev/null <<'EOF'
PERSISTENCE_MODE=local
PERSISTENT_MOUNT=/
PERSISTENT_DIR=/var/lib/system-bootstrapper/platform
EOF
sudo chmod 0600 /etc/system-bootstrapper/persistence.env
sudo env GITLAB_SSH_BIND=127.0.0.1:2222 GITLAB_REGISTRY_BIND=127.0.0.1:5050 \
  system-bootstrapper install --checkout "$PWD" \
  --controller "$CONTROLLER_RELEASE" --wizard "$WIZARD_RELEASE" \
  --persistence-env /etc/system-bootstrapper/persistence.env
```

Use the Linux filesystem under WSL, not a Windows-mounted data directory.
Startup validates free space, permissions and filesystem behavior. Existing
`PERSISTENT_MOUNT` selectors without a mode retain their volume semantics.
For an explicit live volume, select `PERSISTENCE_MODE=volume` and its actual
mount/UUID; a missing selected volume fails closed rather than creating local
replacement data. Changing the mode never migrates an existing installation.
See [working storage and backup media](docs/PERSISTENT_VOLUME.md).

Install Certbot separately on hosts using HTTPS, then run
`sudo system-bootstrapper host-bootstrap install-volume-host --checkout "$PWD"` for persistent TLS state and
renewal integration. Local mode needs no extra mount dependency. Neither Docker,
normal service startup nor certificate renewal depends on an external Seed target.

`system-bootstrapper install` verifies the clean checkout and recorded Wizard source identity
against the pulled public-image identities. It refuses an existing main
configuration or GitLab data rather than treating a reinstall as an upgrade.
It records only the two release image selectors in the private
`configuration/.release-images.env` and invokes native startup with builds
disabled. Ordinary subsequent `sudo system-bootstrapper start --checkout "$PWD"` calls reuse that profile;
explicit saved main-configuration selectors still take precedence. `--install-host`
can perform the Docker installation when it has not already been run. This
installer does not restore a Seed, import a configuration ZIP or issue certificates.

On a fresh local installation, open `http://localhost/` on the host. The pulled
Bootstrapper starts the configuration Wizard and Sync proxy. Allow time for
image downloads and service startup. Read the generated first-setup Sync login privately from
`PERSISTENT_DIR/configuration/sync-auth.env` (mounted at `/state/sync-auth.env` in
the controller). Saved main configuration in `configuration/.docker.env` is
loaded afterwards and may override `SYNC_USER` and `SYNC_PASS`; use those saved
values when present. Startup logs do not print the password.

Under WSL, keep an Ubuntu shell open while using the platform: systemd services
alone do not keep the WSL instance alive. See
[Microsoft's WSL systemd documentation](https://learn.microsoft.com/en-us/windows/wsl/systemd).

## Seed lifecycle

### First-setup suggestions in the Wizard

`Synchronize → Fetch` first requests the saved configuration. Only a missing main
configuration (HTTP 404) triggers the authenticated `GET /config/suggestions` endpoint. Authentication and
other server errors do not trigger guesses.

Suggestions use the generated NGINX routing templates when available. Missing
service hostnames can be proposed from the connection/server hostname. These
are suggestions only: they do not verify DNS, provision domains or establish
that HTTPS is available. IP addresses, Docker-style container IDs and the
example.com/org/net placeholder domains are not used to invent hostnames.
Unknown values remain blank in the Wizard. Passwords and runner tokens are
not inferred. The user must complete and verify the form before pushing it.

The Wizard marks derived values with `*` and a tooltip asking the user to verify
them. A saved configuration always takes precedence, including values that the
user might want to change. Reading suggestions never creates or changes a
configuration, starts services, or applies a seed.

This keeps the configuration workflow (`Open` / `Backup`, `Push` / `Fetch`)
independent from the persistent-data workflow (`Harvest` / `Seed`). Configuration
is persisted separately beneath `platform/configuration` and mounted at `/state`;
suggestions themselves never save or apply configuration automatically.

After compiling sync, run `node tests/sync/config-suggestions.js`. The API test
`node tests/sync/config-suggestions-api.js` must run in a disposable container: it
starts its own sync process on port 8071 with a temporary configuration tree.

### GitLab first administrator login

The username is `root`. For a fresh database, the bootstrapper generates a unique
initial password, or accepts `GITLAB_INITIAL_ROOT_PASSWORD` (at least 12 characters)
from the complete private main configuration at
`PERSISTENT_DIR/configuration/.docker.env`. The controller reads this through
its `config/system/.docker.env` compatibility link; the persistent saved configuration
takes precedence over configuration embedded in an image. The tracked example
deliberately has no shared default password.

Read the password locally after startup:

```bash
sudo docker exec system_gitlab_1 cat /etc/gitlab/bootstrapper_initial_root_password
```

This root-readable file lives in the persistent GitLab configuration volume and
is retained across restarts, unlike GitLab's temporary initial-password file.
It is also included when harvesting the GitLab configuration into a seed: treat
that seed as containing credentials. Store the password privately and change it
after login. The retained file records the initial password, not later changes.
An existing file is never overwritten, and an existing PostgreSQL directory
without that file causes generation to be skipped. Setting this option does not
reset an existing GitLab account; use GitLab's password-reset procedure instead.

Sync and GitLab administrator credentials are separate. The retained password
file must not be published in a repository or diagnostic log.

Run `node tests/gitlab/root-password.js` to check the initialization behavior
using temporary directories without touching a running GitLab installation.

### Persistent state

`SEED_DIR` is an independently selected backup destination. Its optional
`SEED_MOUNT`/`SEED_UUID` identify removable storage and are checked only when
creating or reading a Seed. Local live mode requires an external backup
filesystem; legacy volume mode may keep a disjoint Seed on its retained volume. A transient operation helper binds that destination;
normal controller/GitLab containers do not retain a `/seed` mount. Harvest
creates a completed recovery snapshot containing service data from `/srv`, TLS
files from `/ssl`, and complete Certbot account/renewal state. It stops GitLab,
requires a clean exit, verifies a checksum/ownership manifest, and atomically
selects the new snapshot through `seed/current`. Earlier snapshots are retained.

Seed restore is explicit; startup does not automatically overwrite live data.
Restore requires fresh live service-data directories, GitLab absent or stopped,
a completed manifest and the same GitLab image identity. An incomplete or
legacy unmarked Seed is rejected before copying. A missing Seed leaves existing destination data alone.
Configuration remains a separate Wizard backup, and the Wizard does not download
service-data Seeds. See the [recovery contract](docs/RECOVERY_CONTRACT.md) for
locks, failure handling and restoration on empty storage.

The shell/rsync regression uses temporary data and a fixture Docker command:

```bash
node --test tests/operations/storage-copy.test.cjs
```

Run the [full disposable acceptance suite](tests/e2e/README.md) to exercise real
GitLab, registry, runner CI, configuration export and TLS renewal together.

## Shutdown

Use the already prepared host runtime; source-development installs must pass the
explicit Node PATH shown above.

```bash
sudo system-bootstrapper stop --checkout "$PWD"
```
