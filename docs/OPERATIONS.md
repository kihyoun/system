# System Bootstrapper CLI

You build it. You own it.

Operator commands use the platform's typed services in a standalone context.
The explicit `api` command starts the authenticated Sync HTTP application.
Use the CLI version distributed with your accepted System release.

With Node 24.22.0 and the matching npm toolchain available:

```sh
npm install --global --ignore-scripts @systembootstrapper/cli@2.0.1
```

This installs the CLI, not the platform. A fresh platform uses the repository's
Quickstart, which prepares its own pinned host runtime with nvm. Installation,
Harvest and restore require root on the selected Docker host; run only a reviewed
CLI version with explicit accepted source and image inputs.

```sh
system-bootstrapper --help
system-bootstrapper --version
```

Displaying help, the version or the welcome banner requires no installation
configuration, network connection or host tools and changes no platform state.

## Service status and recent logs

Run these commands on the platform host with access to the local Docker daemon.
They also work before Sync is configured and after a managed service stops.

```sh
sudo system-bootstrapper status
sudo system-bootstrapper status gitlab --json
sudo system-bootstrapper logs controller --lines 60
sudo system-bootstrapper logs web --json
```

The service names are `controller`, `wizard`, `web`, `sync`, `gitlab` and
`runners`. With no service argument, status lists all six. It shows presence,
Docker state, health if defined, restart count and known exit conditions.
A managed container without a Docker health check still appears in status.
Its JSON `health` field is `null`, and the text output shows `no health check`.
The Sync entry is the first-start NGINX access point. The API runs inside the
Controller. A running runner manager can still need registration in GitLab.

Logs accept 1–200 recent lines per instance and default to 60. The command shows
UTC timestamps, severity, recognized event summaries and the number of
suppressed lines in the selected snapshot. For multiple runner managers it
reports up to eight and counts any additional instances. An absent service
produces an empty observation, even before first startup. The commands exit 1
when the inspection fails or a log snapshot is unavailable or changed during
the read. Invalid arguments exit 2. Readable and JSON output use the same
observations.

Neither command reads a remote Docker context or changes services. Log events
omit raw messages, credentials, network addresses and request parameters.
If more detail is needed, use the handbook's independent Docker fallback on
the daemon host and keep raw output private.

## Update the installed CLI

Choose the exact stable public tag that you reviewed, then run on the installed
host with sudo:

```sh
sudo system-bootstrapper self-update status
sudo system-bootstrapper self-update install vMAJOR.MINOR.PATCH
system-bootstrapper --version
```

Replace the tag placeholder with the reviewed version. The installer uses the
official public release and verifies the metadata checksum, tag, commit, source
tree and bundled CLI checksums. It uses the installed Node environment and
installs offline from the verified archive with lifecycle scripts disabled.
It checks the staged command before selecting it and verifies the installed
launcher afterward. The installed platform's Controller, Wizard, configuration
and data are untouched. Use the version-specific upgrade procedure to change
the platform.

The previous executable remains on disk. If a new CLI causes problems, use:

```sh
sudo system-bootstrapper self-update rollback
system-bootstrapper --version
```

Rollback verifies and selects the retained previous CLI locally. Repeating
rollback after a completed rollback leaves the same version selected. If
the update is interrupted, check `self-update status` and use
`self-update recover` to reconcile its recorded switch. Recovery checks which
runtime the launcher actually selects, then verifies it or restores the
verified predecessor. Keep the versioned runtimes and their private selection
record intact.

If the installed command predates self-update or cannot start, invoke an
update-capable CLI from a trusted, separately prepared runtime or reviewed
checkout. Supply the exact absolute path to its prepared entry point:

```sh
sudo /opt/system-bootstrapper-runtime/bin/node /absolute/reviewed/runtime/dist/cli/main.js self-update install vMAJOR.MINOR.PATCH
```

The same entry point can run `self-update recover` or `self-update rollback`.
Use the independently verified executable with the installation's supported
Node version. The [host-runtime preparation](../Prepare-Host.md#prepare-the-host-operations-runtime)
guide explains how to verify and prepare those files. Retain the original
Quickstart runtime because it contains the Node executable used by the CLI.

Storage operations require the installation's explicit persistence and Seed
selectors, native Docker tools and the accepted controller image. Prepare these
inputs using the host instructions before maintenance. A missing backup medium or
an incompatible image fails closed; it never creates a replacement Seed on the
system disk. See the repository handbook for the complete installation, backup
and recovery procedures.

For example, after preparing the accepted checkout, controller image and private
persistence selector, inspect a Harvest without copying data:

```sh
system-bootstrapper harvest \
  --checkout /opt/system-bootstrapper \
  --image YOUR_ACCEPTED_CONTROLLER_IMAGE \
  --persistence-env /etc/system-bootstrapper/persistence.env \
  --check-only
```

Replace the image placeholder with the accepted immutable image reference.
Check-only is a preflight, not a backup. Remove that flag only when you intend to
run Harvest. Restore uses the same selectors and optionally
`--configuration-backup /absolute/private/configuration.zip`. Preserve the matching
configuration separately from the Seed. Retain the runtime, source, image payloads
and backups before maintenance; reinstalling this package from npm is not an
offline recovery procedure.

The public package contains compiled operation code and its required validation
assets. It has no install-time scripts. Builds and publication run in GitLab;
GitHub provides the public source and accepted release documentation.

`system-bootstrapper upgrade` invokes the shared official-release upgrade
coordinator. Its `--operation plan|apply|status|recover` options use the same
reviewed plan, matching backup and retained checkpoint as the repository entry.
`system-bootstrapper controller-update` exposes the shared controller/Wizard
update and rollback operation for explicit candidate evidence. Neither command
starts an HTTP server or grants permission to deploy. Keep the version-specific
prerequisites and accepted artifacts described in the release and controller
guides; a controller rollback does not reverse a GitLab database migration.

To abort an interrupted promotion, use the retained checkpoint and the same
reviewed checkout and persistence configuration:

```sh
sudo system-bootstrapper promotion-abort --checkout /opt/system-bootstrapper \
  --checkpoint-dir /path/to/retained/checkpoint \
  --persistence-env /etc/system-bootstrapper/persistence.env
```

This invokes the shared recovery service without starting an API server. It
checks recorded ownership and retained images before recovery. An uncertain
operation keeps its leases and checkpoint for reconciliation; do not delete
those files to force a retry. This command does not reverse a GitLab database
migration.

`system-bootstrapper recovery-export` invokes the same shared host service as the
repository recovery-export entry. Supply the reviewed absolute checkout, private
release/evidence inputs, configured GitLab URL, token file and output path described
in the controller reference. The command retains accepted image bytes and source
identities; it does not perform a Harvest. `system-bootstrapper gitlab-credentials
--help` describes the private automation credential lifecycle in the controller
mount namespace. Its successful output contains account/token metadata only.
The CLI and controller ship the same source-owned lifecycle evidence validators
as explicit package assets, so offline recovery does not load missing code from
outside the installed package. Packaging checks compare those bytes with source.

`system-bootstrapper recovery verify|load --checkout /absolute/reviewed/source
--directory /absolute/retained/recovery` shares the offline manifest and image
services. `verify` audits the manifest; `load` reconstructs its accepted image
identities without starting services. `--configuration` additionally checks the
selected configuration. Legacy `--checksums-only` supports audit only, and cannot
load images or approve configuration. Preserve the independently recorded manifest
hash and supply it with `--expected-manifest-sha256` when available.

The [operation architecture and entry-point inventory](ARCHITECTURE.md) maps
API/CLI compatibility paths, privileges, durable ownership, native boundaries,
focused tests and failure/recovery responsibilities across the platform.

Current System, Wizard and generated project jobs invoke the ordinary
`system-bootstrapper project-ci` command. Its thin CLI adapter creates the shared
Nest `ProjectCiModule`; browser checks, builds, verification, deployment and
cleanup use the same services as the controller. Node, npm and native tools remain
explicit pinned job prerequisites.

For the source-bound regular npm package, retained archive and receipt, follow
the canonical [CLI companion package preparation](../templates/project-bootstrap/wizard-build/README.md#prepare-the-cli-companion-package).
That reference contains the reproducible local build, packaging, offline install,
artifact verification and source-export procedure, plus the guarded migration
rules for existing reservations.

Starter React, Angular and Web projects use the same regular CLI package with
`system-bootstrapper project-ci application CHECKOUT build|verify` and
`system-bootstrapper project-ci application CHECKOUT deploy review|beta|prod` or
`stop review`. The committed `.system-bootstrapper/application-v2.json`
records the project key and enabled hosts. Build jobs pass an immutable registry
digest through `app-image.env`; HTTP verification checks the project identity in
the served page before deployment jobs can run. The application is a normal SPA,
not a Nest application.

Deployment requires the platform's existing project/environment network. A
successful deployment transfers the exact container to its persistent application
owner; failed starts clean only resources created by that job. Replacement and
stop require the exact project/container owner label and full container ID.
Unlabelled historical containers are refused and require an explicit migration;
editing a starter does not authorize deleting unrelated resources or replacing
an existing project's CI files.
