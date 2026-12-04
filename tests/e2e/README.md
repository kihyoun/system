# Disposable platform acceptance

`candidate.js` runs an explicit private-daemon smoke or full-platform scenario.
It is separate from the isolated manifest; offline transports verify its
lifecycle contract without starting Docker. The required root CI platform gate
runs the full scenario, including native shared System setup and Beta
lifecycles, configuration-plus-Seed recovery, uncached private Wizard image
retrieval and local ACME renewal.

## Boundary and prerequisites

Use a trusted Linux driver with Node 24 and Docker CLI access to the intended
outer Docker daemon. No existing System installation, WSL account, local seed,
private configuration, globally named platform container or workstation path is
an input. The driver may run inside a CI container: HTTP requests execute through
Node in the private candidate bootstrapper, not through the CI container's
loopback. No port is published on the outer daemon. HTTP probes run through Node inside
the owned candidate, through its private bridge gateway and private NGINX.

The driver creates one randomly named, ownership-labeled **privileged DinD**
container, an owned network and a Docker-data volume. DinD has its own Unix
socket; the host socket is never mounted into it. Fixed `system_*` names, inner
Docker networks, ports 80/8071/5050 and service volumes are confined to that daemon.
The inner bootstrapper receives that **inner** socket because normal System
startup requires it. Never reuse this harness for untrusted candidate code:
privileged Docker execution shares the host kernel and is not a host isolation
guarantee. No additional GitLab runner is provisioned on the outer platform.

Before any real run, review the exact candidate and DinD image, obtain the
coordinator's resource lease and agree a test window. The DinD container is
limited to four CPUs and 12 GiB RAM. Budget additional headroom on the outer
host, image archives, image extraction and GitLab's data volume; Docker's volume
does not enforce a disk quota. Disk/RAM checks and a lease must happen outside
this driver before invocation. Smoke scenarios use an internal outer network.
The guided scenario uses the exact existing System candidate commit transported
as a private Git bundle. It verifies the commit tree and native `apps/wizard/` tree,
pushes only into its existing owned disposable project with `ci.skip`, and uses
the existing prebuilt helper and Wizard images. It creates no additional System
build or candidate pipeline. Ordinary application Review/Beta tests remain.

GitLab, Sync, Wizard and System Beta use exact-host TLS through the existing
local ACME authority. The registry retains the private HTTP endpoint on port
5050; this scenario does not claim HTTPS registry verification.

After GitLab and its runner become ready, `operational-cli-observation` compares
the installed CLI's status and log output with Docker's view of the owned services.
It checks the container identities before and after the commands. A service without
a Docker health check has `null` health in the JSON output. If a Docker command
fails, the receipt identifies the operation. For example,
`operational-cli-services-before-failed` identifies the initial service inspection
and `operational-cli-logs-json-failed` identifies the CLI's JSON log request.
Command output and log contents stay out of the receipt.

After guided HTTPS configuration, the original candidate runs
`firewall-candidate-https-dns-hairpin`. The verifier first confirms the
identity of the inner Docker daemon, its network namespace, the controller,
runner, web proxy and private ACME network. It installs the production firewall
rules in that daemon's namespace. The controller resolves the GitLab name
using the fixture DNS server and requests `/users/sign_in` over TLS using the
issuance root. A native counter must record the translation to the private
bridge gateway. The verifier then removes the translation and repeats the
GitLab check from the inner daemon, a bridge peer and the runner's network
namespace. The daemon also checks the HTTP sign-in route and the ACME directory.
The ACME request identifies its client and checks the directory response for
the `newNonce` field. See [RFC 8555, section 6.1](https://www.rfc-editor.org/rfc/rfc8555.html#section-6.1).

The production rules stay active during guided Beta setup, deployment and
stop. `firewall-candidate-rules-active-through-ci` checks their presence
afterward. `firewall-candidate-rules-cleanup` verifies removal of the two
fixture-owned tables, including after a failed route check. An earlier failure
can leave later stages absent from the receipt.

For a failed check, read the stage's `reason` in `results.json`. For example,
`firewall-web-rules-install-kernel-check-failed` identifies nft validation
before the write. A `kernel-commit` failure occurs during the write. When nft
reports an exact matching rule, the reason can also identify the logging or
translation statement. `firewall-web-controller-probe-dns-request-failed`
identifies the controller's DNS lookup. A name ending in `unrecognized-exit` records a
confirmed exit without a matching diagnostic. A transport failure can carry
a system error such as `ETIMEDOUT`. If cleanup also fails, its stage retains
its own reason.

Before changing GitLab's TLS configuration, the original candidate waits for
its asynchronous default Wizard registration to finish. The HTTPS Beta baseline
checks registration again. A rejected managed-CI commit preserves its original
public error message; Sync logs only a validated numeric HTTP-status marker.
The candidate reads a bounded log suffix only for that failure and retains the
fixed status code, never the upstream response or unrelated log contents.
Neither readiness nor diagnostics retries a failed registration or starts a
pipeline.

The v2 evidence boundary is `native-lifecycle-with-contract-verifier`. Real native
setup reserves Beta in the shared project; real binding, Docker deployment,
image ownership, TLS, stop and cleanup run on the owned platform. Pipeline
authorization is checked by the unchanged production verifier's positive and
negative contract tests. The test-only helper selects `contract-fixture`
explicitly; production Runtime has no fixture switch. Fixture pipeline/job
identities are labeled as fixtures and never published as successful native CI.
The parent candidate is still running, so its completion cannot authorize itself.
Production configuration and running image must remain unchanged throughout.

The publication validator accepts this explicit v2 schema and retains historical
v1 validation. Neither offline harness tests nor check-only operator preflight
establish a completed native disposable run. All native phases share the fixed
absolute deadline, with bounded cleanup and no automatic extension.

Disposable GitLab instances use `puma['worker_processes'] = 2` through the
official `GITLAB_OMNIBUS_CONFIG` environment variable. Nested containers can
detect the outer host's resources instead of the private daemon's limits.
The original and restored controllers supply the same setting; native GitLab
startup forwards it during initial creation, upgrade and rollback. This uses
the declared unmodified GitLab images and leaves ordinary startup unchanged
when the variable is unset or empty. The setting is evaluated before
`gitlab.rb` and is not written into that file, so each controller creation
must supply it. See GitLab's [Docker configuration](https://docs.gitlab.com/install/docker/configuration/#pre-configure-docker-container)
and [Puma sizing](https://docs.gitlab.com/administration/operations/puma/).

## Explicit inputs

Create a public JSON specification with `daemonImage` as an exact Docker DinD
release **and verified sha256 digest**. There is deliberately no floating or
invented default. `images` must contain exactly these roles:

| Role | Input | Private-daemon tag |
| --- | --- | --- |
| `candidate` | Complete candidate System image, including its pinned Wizard files and installed Sync dependencies | `system-candidate:under-test` |
| `wizard` | Prepared Wizard web image | `systembootstrapper/wizard` |
| `gitlab` | Selected supported GitLab image | `candidate-gitlab:under-test` |
| `runner` | Compatible GitLab Runner image | `candidate-runner:under-test` |
| `nginx` | Selected NGINX image | `nginx:latest` (an inner compatibility alias only) |

Each role has `archive` (an absolute driver-local regular image archive file,
created with `docker image save`) and `id` (the exact `sha256:` image ID, obtained
with `docker image inspect --format '{{.Id}}' IMAGE`). These are **image IDs**,
not registry manifest digests. The daemon is pinned by registry digest; each
loaded role is verified by image ID before its expected local alias is assigned.
The archives must contain all required service image layers. The driver streams
only these explicit files, not the checkout, host Docker storage or existing data.
The bootstrap invokes the committed `prepare-local` storage guard with the
owned private host root, creates live directories at `/candidate-data/platform`
on that daemon's root filesystem and mounts configuration at `/state`. A separate
journaled lightweight owner supplies an external backup volume at `/seed-device`;
the configured backup mount `/external-seed` is absent during normal startup. These are disposable candidate paths, never the
Production attached volume. Every Docker operation is capped by the remaining
overall budget as well as its own timeout.
Use candidate images built without private configuration or credentials.

For example, the shape of one role is:

```json
{"archive":"/job/images/candidate.tar","id":"sha256:<64 verified hexadecimal characters>"}
```

`readinessMilliseconds` is optional (1,000–1,200,000; default 1,200,000 per smoke
readiness gate). Ordinary smoke has a twenty-minute budget; ACME without a GitLab
upgrade shares one twenty-five-minute budget across all owners. A GitLab upgrade
without guided previews has sixty minutes. `guidedPreviewAcceptance === true`
and `gitlabUpgradeAcceptance === true` together select seventy-five minutes;
adding a prepared `publicUpgrade` fixture selects 360 minutes for its
additional native public CLI, backup and recovery coverage.
Each scenario uses one absolute deadline, checked between bounded Docker/HTTP
operations. Normal full-acceptance Docker calls use the remaining shared budget
instead of a competing transport timeout. Native operation limits still apply.
Readiness polling, explicit diagnostic calls and owned cleanup keep their separate
bounds. Ordinary smoke retains the ten-minute archive-load and two-minute default
Docker limits. Individual HTTP requests retain their existing limits (normally ten
seconds). An explicit event-loop yield before every Docker operation delivers
queued signal callbacks. Cancellation is observed between operations, so a
synchronous call can delay cooperative cancellation until its effective deadline.
CI must retain the receipt and allow guarded cleanup after forced termination.

From a committed LF checkout (the signed example must validate unchanged):

```sh
SYSTEM_DISPOSABLE_CANDIDATE=I_ACCEPT_PRIVILEGED_DISPOSABLE_EXECUTION \
  node tests/e2e/candidate.js /job/candidate-spec.json
```

Temporary random GitLab root and Sync credentials are generated in memory and
written through stdin only into the disposable daemon/candidate. They are absent
from command arguments, the public specification and reports. Configuration is
generated from the public example, changing only named assignments after the
signature; an invalid Cube fails closed. No private host configuration is read.

## Native cleanup and controlled growth

`test:platform-candidate` adds the `cleanup-native-controlled-growth` stage to
the original daemon before any platform services start. It verifies the actual
cleanup CLI's dry-run inventory, then exercises the same service and Docker
backends through three build and cleanup cycles. Each cycle builds a small
`FROM scratch` image with network access disabled and creates an isolated
container, network, populated volume and runner cache. It verifies their removal
and compares the daemon inventory with the baseline. Active-job resources,
including a running BuildKit worker, foreign resources, lookalikes and protected
production/recovery fixtures survive every sweep. A separate process holding
the daemon lease is killed after an independent contender observes it. The
contender must adopt a new lease, release it and verify the lock is gone.
The three sweeps use pre-cleanup. A separate post-cleanup checks that an
attested current job can remove its own disposable container.

The receipt identifies `isolated-job-state-fixture` as the source of job state
and runner eligibility. CI job-token verification runs through the actual CI
cleanup entry point. The candidate measures real capacity after cleanup and
records the signed difference in available bytes on the Docker volume filesystem
for each cycle. Other activity on the backing filesystem can affect that net
change. Docker object removal and bounded inventory growth are checked separately
against the inventory taken after the shared capacity probe is established.

For a standalone run, obtain the same resource lease as the full candidate. Build
the Controller from the [committed candidate context](../README.md#full-system-and-platform-gates)
and export its image with `docker image save`. Use a containerd-backed Docker
image store on the preparation daemon to preserve exact OCI descriptors during
handoff. The following command stages the pinned Node and BuildKit images into
an existing private directory and prints the two `cleanupImages` records:

```sh
node -e 'console.log(JSON.stringify(require("./tests/e2e/cleanup-native").prepare(process.argv[1])))' /absolute/private/images
```

Use those records and the exact Controller image ID in a private JSON spec:

```json
{
  "daemonImage": "docker:29.9.2-dind@sha256:9e79b879b177fbd72c34376a3dd3d91747da5db49e1f560f76aea59561471977",
  "images": { "candidate": { "id": "sha256:<controller-id>", "archive": "/absolute/private/images/controller.tar" } },
  "cleanupImages": {
    "node": { "id": "sha256:<node-id>", "archive": "/absolute/private/images/cleanup-node.tar" },
    "buildkit": { "id": "sha256:<buildkit-id>", "archive": "/absolute/private/images/cleanup-buildkit.tar" }
  }
}
```

```sh
SYSTEM_DISPOSABLE_CANDIDATE=I_ACCEPT_PRIVILEGED_DISPOSABLE_EXECUTION \
  node tests/e2e/candidate.js cleanup-native /absolute/private/spec.json
```

This mode creates and removes its own journaled daemon and internal network. It
loads only the Controller and the two fixture images. Preparation exports the
fixture archives directly by digest. The private daemon verifies the
loaded descriptors and image IDs, binds each repository to its verified digest,
and checks the exact pinned references before running the fixture. The fixture
receives only the private socket. Legacy Docker archives that cannot preserve the
pinned OCI descriptors fail the test handoff. Results appear in the same JSON and
JUnit receipts as other candidate tests.

## Evidence and cleanup

The first smoke gates require a routed HTML response from the Wizard, a real
Sync login, and authenticated Fetch of the signed main configuration with the
same temporary Sync credentials. This proves neither browser rendering nor
GitLab/runner/registry readiness. It does not enable Wizard source/build workflows,
create deployment pipelines or perform a Production rollout. Normal bootstrap's
default Wizard registration occurs only inside the disposable candidate.

`test-results/e2e/<run-id>/results.json` records bounded stage outcomes, exact
owned resource identities and image IDs; `junit.xml` provides CI test evidence.
No raw Docker logs, raw HTTP bodies, tokens, credentials or subprocess error
output are published. Use the sanitized stage/failure codes for diagnosis. The
receipt is checkpointed
before each outer resource creation so an interrupted create can be reconciled.
Each receipt is written completely to a unique same-directory temporary file,
fsynced, closed and atomically renamed over the previous receipt. An interrupted
or disk-full write retains the previous complete receipt, including a pending
creation name if the subsequent full-ID checkpoint failed. Abrupt process exit
can leave a small incomplete `.tmp` file; cleanup reads only `results.json`.
On the Linux driver, a checkpoint also fsyncs the containing directory after
each rename. Report directories and their ancestors are synchronized from the
leaf through the filesystem root before resource creation, including existing
paths that a previous failed checkpoint might have created without persisting.
Any synchronization failure aborts the checkpoint. These guarantees depend on
the filesystem and storage honoring fsync; retain receipts on persistent storage.
Native Windows fixtures verify process-crash atomic replacement, but Node's
Windows filesystem API does not provide the same directory-fsync guarantee.
Windows fixture success must not be presented as power-loss durability evidence.

Cleanup runs on success, failure and cooperative SIGINT/SIGTERM. It lists stopped
containers too, distinguishes absent resources from an unreachable daemon and
checks exact names, ownership labels and full IDs before removal. A failed or
foreign container blocks dependent volume/network teardown. Cleanup failure
turns success into failure and never converts a primary failure into success.
It uses no global prune and does not touch another run's resources.

After SIGKILL, power loss or an unavailable daemon, retain the receipt and retry
only this cleanup entry point once the intended outer daemon is available:

```sh
SYSTEM_DISPOSABLE_CANDIDATE=I_ACCEPT_PRIVILEGED_DISPOSABLE_EXECUTION \
  node tests/e2e/candidate.js cleanup test-results/e2e/RUN_ID/results.json
```

A pending creation without an ID is inspected by its unique journaled name;
ownership and the resulting full ID must be proven before deletion. Unknown or
foreign instances are refused. Cleanup does not adopt, copy or destroy an
existing System installation. Forced process termination cannot guarantee
immediate cleanup; CI must retain receipts and run an independent cleanup hook.

## Offline lifecycle contracts

Native Node offline fixtures cover command construction, private-daemon socket
boundary, loopback binding, exact image identity, successful and refused Fetch,
signature preservation, temporary credential/report separation, timeout and
cancellation, stopped/absent resources, pending-create recovery, foreign-resource
refusal and daemon/removal failures. Regressions also exit a child process during
a partial receipt write, fail the post-create ID checkpoint, recover the prior
pending receipt, and deliver a macrotask SIGTERM handler between copy and load.
Ordered injected-IO fixtures additionally check Linux directory persistence and
refusal to create resources after either ancestry or post-rename sync failures.
They invoke neither Docker nor live HTTP:

```sh
node tests/shared/disposable-candidate-contract.js
```

These offline fixtures do not establish privileged candidate execution or a real
GitLab pipeline. Run the required full-platform gate for those behaviors. Existing
`*/live/` scripts are not automatically imported; their fixed-name assumptions
must be adapted explicitly to the owned private daemon.

## Required full-platform CI

`test:platform-candidate` runs after every isolated/image test and blocks the
existing publishing stage. Its trusted Node 24 / Alpine parent installs the same
pinned CLI utilities as System, builds the full System context and the Wizard
from the validated pinned snapshot, and preloads the pinned service images.
The job is serialized with a GitLab resource group. Image preparation has a
separate bounded budget. The combined guided-preview/GitLab-upgrade execution
with a public-release upgrade fixture has one fixed 360-minute limit, shared
by the original host, restored host, ACME authority and side owners. Without that
additional fixture the combined scenario retains seventy-five minutes. The runner
script allows 390 minutes, the separate cleanup allows ten minutes and
the job limit is 405 minutes.
The runner host needs twelve GiB candidate RAM plus its existing platform/job
headroom and enough free disk for image archives, extraction and GitLab state.

The CI specification explicitly sets `fullAcceptance: true` and supplies a
matching pinned runner helper image through `supportImages.helper`. In addition
to routed HTML and authenticated signed Fetch, the full driver verifies a fresh
GitLab and runner, repeats registration without duplicate pools or active setup
credentials, creates an owned private project, runs a real Docker build/push/
pull/run pipeline with artifact delivery, and proves a deliberate failed job
blocks the downstream delivery job. It revokes its temporary API credential
and confirms HTTP 401 before stopping services for the seed cycle. The configuration-plus-Seed recovery adapter below exercises the external
backup-to-fresh-local lifecycle and its failure guards within the same run.
No Production rollout is performed.

The manifest records individual stage outcomes and sanitized numeric pipeline/
job/project identities. Failed pipelines retain sanitized job status/reasons,
without raw traces, credentials, configuration or Docker output. Both shell
traps and GitLab `after_script` replay ownership-checked cleanup receipts. Only
job-labeled built image tags are removed; shared pinned public image caches are
retained. No global prune is used. Forced host loss still requires replaying the
retained receipt once the daemon is reachable.


## Configuration-plus-Seed cold recovery

Image preparation requires `recovery.js` when the committed source includes the
Seed manifest implementation, enables `recoveryAcceptance`, and extracts
the actual Wizard configuration-export model bundle from the freshly built Wizard
image. The exporter is an explicit private file input, checked by SHA-256 and the
pinned Wizard source revision. Its ZIP uses the same model and generator as Backup;
it contains configuration only.

The adapter records synthetic GitLab users, repository head, an issue, an encrypted
CI variable and an existing registry digest. It also creates a separate source
branch and draft MR with a discussion and reply; the default branch is unchanged
and its small fixture commit skips CI. Without local ACME it creates a
synthetic TLS certificate and account/renewal layout; with that phase it uses a
real fixture-issued certificate. It fetches saved main/project configuration
through the authenticated API and verifies a configuration-only export through the
Wizard model inside the original daemon.

The original candidate submits one authenticated coordinated Backup request.
The `recovery-seed-observer-disconnect` stage closes the client's TLS socket after
HTTP 202 headers and reads the durable operation journal once the socket has closed.
The stage requires the journal to show the operation still working. A separate
connection reads that operation by ID through helper completion. The
`recovery-seed-pair` stage checks that exactly one operation and one Seed were
created and verifies that the downloaded ZIP, durable status and current Seed
manifest describe the same backup. The candidate reads the completed journal
through the same status reader as the API. That reader derives `elapsedMs` from
the recorded start and helper completion times. The candidate compares the full
JSON response with this independently read status, then checks the Seed identity
and the downloaded bytes. The report records
`evidence.backupObserverDisconnectVerified` after this proof and archive capture.
Only the paired ZIP and the completed marked Seed leave the original owned DinD
daemon as recovery inputs. Binary transfers use file descriptors and checksums
use bounded buffers. If the pair check fails, the recorded reason identifies the
operation. For example, `recovery-seed-pair-status-projection-failed` points to
the journal comparison, and `recovery-seed-pair-archive-digest-proof-invalid`
means the candidate could not confirm the transferred ZIP's checksum against the pair.
Private archives have mode 0600 beneath a mode-0700 temporary directory; they never
enter public CI artifacts or reports.

The original daemon, Docker-data volume and owned backup volume are removed before a fresh owned
daemon starts. Recovery uses a different empty data root and reloads only the
explicit images built from the committed source and pinned public dependencies.
It prepares fresh local live storage through the committed host-root guard,
imports the real ZIP before provisioning and extracts only the completed Seed
onto a separately owned backup mount. Missing backup storage must leave running
services unchanged. The global live lease excludes operations across backup
destinations. The helper rejects a nonempty restore target. To test corruption,
the candidate creates a small separate Seed on the same backup mount and runs
the restore preflight against it. It then damages one file in that Seed and
requires the helper to refuse it before writing live data. The original paired
Seed stays available for the subsequent restore.

The transient helper restores the original pair. The candidate rebinds the
Certbot renewal paths and detaches the configured backup mount before starting
services. An authenticated Push of the same ZIP must complete without restarting
the controller. The test then explicitly restarts the controller and verifies
Fetch and service access with the backup mount detached. Only the declared
images, ZIP and Seed supply recovery inputs. Expected credentials and identities
are used to check the recovered services.

The restored instance must pass CA-verified HTTPS with the expected host/SNI,
authenticated configuration Fetch, account/certificate/renewal-path preservation,
and GitLab user/project/repository/issue/encrypted-setting/registry identity checks.
The fixture exports an explicit `WIZARD_ALIASES` setting. Its alias must return
HTTP and CA-verified HTTPS `308` redirects to the configured canonical Wizard,
preserving an encoded path, repeated query keys and encoded query values exactly.
Both protocols must serve the owned HTTP-01 challenge directly, with `404` and
no `Location` for a missing challenge. These checks run before Backup, after
rerender/reload and entry-proxy restart, again on the restored host, and after
the restored configuration Push has restarted the controller. The synthetic
certificate includes the alias SAN; a redirect alone cannot conceal a hostname
verification failure.
MR recovery checks the exact source-branch commit, MR identity, title, description,
state, author and creation timestamp, and both discussion notes' IDs, text, authors,
timestamps and resolution flags. The report exposes only the boolean
`mergeRequestRecoveryVerified`; the private fixture content is not a public artifact.
The restored receipt publishes six bounded `evidence.storage` booleans:
`localLiveVerified`, `externalSeedRestored`, `backupDetached`,
`missingBackupGuardVerified`, `globalLeaseVerified` and
`invalidRestoreGuardVerified`. Their required restored stages are
`storage-global-live-lease`, `storage-refuse-nonempty-and-corrupt-restore` and
`storage-detached-backup-normal-operation`. These are actual native gates, not
claims inferred from the selected storage configuration.

It repeats actual runner/registry CI and its failure gate, then runs a further real
CI job that pulls and executes the original registry blob captured before Harvest.
Both lifecycles share the original overall deadline and cancellation flag. Each has
an independent ownership/checkpoint receipt and cleanup; a cleanup failure fails
acceptance and retains private inputs for targeted recovery.

A synthetic-TLS-only run deliberately reports `acmeRenewalVerified: false`:
restored renewal files are not evidence of a Certbot/ACME renewal. The local ACME
scenario below must also pass to establish actual renewal/deployment.
The offline adapter tests include actual ephemeral HTTPS with a trusted CA,
wrong-host and foreign-CA rejection, lifecycle ordering, cancellation, stream
boundaries and failed-cleanup handling. They do not establish a passed cold run.


The baseline cold fixture uses its explicitly source-built local Wizard image.
Capture preserves any existing `WIZARD_IMAGE`, GitLab/Runner version and host
binding assignments rather than replacing those choices with fixture defaults.
Without the explicit `privateWizardRecovery` scenario, a restored private Wizard
registry pin fails with `wizard-pin-recovery-artifact-not-declared`; it is never
silently changed to the local fixture image.

In the full guided scenario, private-image recovery uses the exact prebuilt
Wizard candidate pushed to the owned shared project's private registry. It
checks the canonical binding, registry digest, image ID and source label. No
additional build or successful pipeline is claimed. The restored daemon omits
that Wizard archive, and rejects any other archive role carrying the same ID.
The nonguided fixture retains its existing owned CI branch and marker layer.
The actual exported configuration pins the registry digest.
The new daemon must have neither its digest reference nor its private image ID
before startup. After Seed restoration, the fresh-source startup helper retrieves
the exact image using a temporary project-scoped `read_registry` deploy token.
The adapter verifies the running Wizard's exact image ID and source revision
(or the legacy fixture's marker), and verifies that
no live reserved recovery token remains. Only then may the report state
`privateWizardPinVerified: true`. The fixture does not supply an old Docker login,
private image archive or substitute image. This scenario requires actual passing
candidate execution; component contracts are not integration proof. A fresh host must not depend on an old Docker login,
and successful local-image recovery alone does not verify the private-pin case.

## Local ACME issuance and renewal

`local-acme.js` implements the `acmeRenewalAcceptance` phase, enabled by image
preparation when the complete adapter, trust files and host scripts are present.
A partial contract fails before platform creation.
`prepare-acme-images.js` prepares only the three exact public image pins declared
in that module; its return value is the required `spec.acmeImages`. The pinned
Certbot archive has an explicit image ID and SHA-256. The committed public Pebble
TLS trust certificate has separate provenance/hash documentation in
`acme-fixture/README.md`; it is never installed in a general trust store.

The authority and DNS server use 192 MiB and 64 MiB on an independently owned
internal Docker bridge with no published port. They survive the original platform
daemon's deletion. Each uses the existing ownership journal and guarded cleanup,
with at most one container/network/volume per owner. A short initializer runs
without network and overrides image-declared volumes with tmpfs. Every owner
inherits the original candidate's absolute deadline and cancellation. An
`acmeRenewalAcceptance: true` scenario without a GitLab upgrade has one shared
1,500-second lifecycle budget, including both platform hosts and these fixture
owners. GitLab upgrades use the sixty-minute budget, or seventy-five minutes
when guided previews are also enabled. Adding the public-release upgrade fixture
to that combined scenario selects 360 minutes. Ordinary smoke retains 1,200 seconds.
Starting a stage or replacing a host never resets the deadline or extends it
automatically.
The outer script and CI-job limits must also retain preparation, publication
and independent cleanup reserve beyond the lifecycle budget. Forced-kill cleanup
must remove heavy platform owners before these fixture owners.

The DNS fixture points the test domains at each owned daemon's private bridge
address. Pebble validates real HTTP-01 requests against NGINX port 80; authorization
reuse is disabled and validation is never bypassed. A real certificate/account is
created before configuration Backup and cold Harvest. After the host switch, the
same account key and certificate are verified, an invalid DNS target must cause
renewal to fail, then the correct new target must allow actual renewal and produce
a different certificate serial. Initial issuance includes the Wizard, Sync and
configured alias names, so Pebble also validates the alias's HTTP-01 route. After
renewal, both Wizard and alias must serve the new serial; the alias must still
pass the exact HTTP/HTTPS redirect and direct challenge checks before renewal
acceptance is recorded. Verified HTTPS uses the independently generated
issuance root fetched over the authenticated fixture control channel.

The candidate-image check loads the ACME adapter from the packaged Controller
with its network disabled and no Docker socket. The adapter loads NestJS from
`/system/node_modules` and the host certificate service from `/system/dist`.
During platform acceptance the same adapter calls that service with the original
and restored storage selections. The service holds the renewal lease while the
pinned Certbot client solves the HTTP-01 challenge. After the deploy hook runs,
the service installs the certificate and private key, checks the running NGINX
configuration and reloads it. Both hosts use the disposable platform's private
Docker socket, account directory and webroot.

Offline contracts verify inputs/trust, tiny resource bounds, ownership, cleanup,
negative-validation gating and real HTTPS trust/SNI. They do not establish a passed
ACME recovery. `acmeRenewalVerified` can become true only after the actual restored
account, renewal, deployment and CA-verified HTTPS stages all pass. Cleanup removes heavy platform owners before tiny clients and the authority
that owns shared fixture resources.

Configuration comparisons decode literal shell assignments without executing
them. Quoted and unquoted exports are compared by exact values; substrings,
duplicate assignments, shell expansion and shell commands cannot satisfy an
assertion. Only explicit source-owned failure codes survive cleanup retries.


## GitLab successor migration acceptance

The committed security-release profile adds `supportImages.previousGitlab`,
`supportImages.previousRunner` and `supportImages.previousHelper` to its explicit
archive inputs. `images.gitlab`, `images.runner` and `supportImages.helper`
identify the patched successor. The isolated baseline and cold-recovery phases
deliberately start the previous pinned GitLab, Runner and helper images.
Independent `:target` aliases retain the new images without substituting them
for the baseline. All archives are pulled by immutable public reference,
inspected and loaded before the internal daemon is created. No production data,
network, socket or credentials are inputs to the candidate platform.

After existing runner, registry, cold recovery and ACME scenarios pass,
`gitlab-upgrade.js` creates additional synthetic pre-upgrade user/project/issue,
merge-request/discussion and encrypted-variable identities. Original-host and
pre-migration captures use distinct encrypted-variable keys scoped to each
candidate owner; each expected key stays in the private identity oracle. The first
proof is never overwritten. Original identities are checked after fresh-host
recovery; pre-migration identities are checked after migration and rollback.
It invokes the same repository upgrade engine as production, using only archive-verified aliases
inside the private daemon. The production CLI does not accept these aliases.
It checkpoints a cleanly stopped old database, migrates the real state to the
patched version and verifies those identities. A new runner job pulls and runs
an image blob published before the upgrade. Finally it restores the exact cold
checkpoint and old image and repeats the identity checks.

The full platform gate uploads four distinct 576 MiB files to the restored
project's Generic Package Registry. It requires 16 GiB of available space on
each of the actual GitLab data and Controller state filesystems before it writes
the fixture. Transfers stream one object at a time. The gate checks every file's
size and SHA-256 before migration, after recovering the interrupted checkpoint
copy, after migration and after physical rollback.

Each transfer client has 96 MiB of memory and half a CPU. On failure the stage
identifies the upload or download, distinguishes a failed launch from an
unconfirmed transfer and preserves a confirmed exit status. If revoking the
temporary token also fails, the same stage records the unverified cleanup.
Confirm the cause of exit 137 from container or kernel evidence.

The test interrupts the real native cold copy after three seconds at an 8
MiB/s limit. It checks that the operation still holds its leases, that the
partial copy has no published checkpoint, and that native abort restores the
previous generation and its data. A completed native copy runs at a 64 MiB/s
limit with up to fifteen minutes for the data transfer. When the public CLI runs
its own database migration, the 64 MiB/s check uses a separately named cold
checkpoint while the services are already stopped. The public CLI creates and
uses its own migration checkpoint. The receipt adds
`gitlab-upgrade-representative-data`, `gitlab-upgrade-representative-interrupted-checkpoint`
and bounded `evidence.gitlabUpgrade.representative` fields for the file count,
byte count, aggregate SHA-256, measured copy size and duration, timeout and
recovery verification.

The restored candidate's receipt contains the three required stages
`gitlab-upgrade-migrated-data`, `gitlab-upgrade-registry-ci` and
`gitlab-upgrade-restored-checkpoint`, plus bounded `evidence.gitlabUpgrade`
image identities and completion flags. Its final cleanup must also pass.
The outer receipt copies the bounded migration proof; the detailed migration
stages belong to the restored candidate receipt. Raw private checkpoints,
configuration, credentials and database logs are never public CI artifacts.

The successor scenario uses one fixed 360-minute overall candidate budget only
when both `guidedPreviewAcceptance === true` and `gitlabUpgradeAcceptance === true`
and a prepared `publicUpgrade` fixture are present. The combined scenario without
that fixture retains 75 minutes. Both include native shared System setup and Beta deploy/stop with the explicit
contract-verifier boundary, cold recovery and both GitLab version transitions. The public-release fixture
additionally executes the real public CLI plan and apply, a fresh matching cold
Seed/configuration backup, interrupted offline image recovery and a separate
controller restart with durable recovery selectors. These are fixed upper bounds,
not runtime guarantees. An upgrade without guided previews retains its 60-minute budget. Original and
restored candidates, the ACME authority and all side owners share the original
absolute deadline; no phase or host switch resets it, and no timeout extends it
automatically. Native upgrade and rollback readiness each allow 900 seconds. In full acceptance
the Docker client uses the remaining shared deadline; smaller scenarios retain
the 1,200-second invocation limit. Readiness
still requires completed background migrations; a successful migration batch alone
does not satisfy that condition. The scenario uses the existing serialized resource
group and 12-GiB/four-CPU private daemon ceiling; check actual host headroom before
starting it. The platform job allows a 390-minute script and a separate ten-minute cleanup
within a 405-minute job limit, leaving time for preparation, publication and artifact
collection. Ordinary smoke and ACME-only lifecycle budgets remain unchanged. A
passing mocked adapter contract is not a successful real migration; use the
complete platform CI gate for that proof. Completed subprocess errors and confirmed
terminal container/identity failures abort immediately. Temporary startup states
may be polled within their existing operation limits. Reports distinguish process
exit failures, operation timeouts and an exhausted overall candidate or cleanup
deadline; a client exiting with status zero after a timeout is not proof that its
remote operation completed successfully.

## Public release CLI upgrade acceptance

`public-upgrade.js` extends the same restored candidate after GitLab migration
and before its existing cold database rollback. Preparation selects the explicit
previous public release from the upgrade graph, verifies public manifest/config
digests separately from recorded daemon IDs and source/job labels, and retains a
clean target checkout with both releases' Git objects and their declared Wizard
tree or historical gitlink. The database migration is a separate check for an
edge that preserves the already selected GitLab and Runner images. This stage
uses the same restored platform.

On the 2.0.1 to 2.1.0 edge, the still-running previous controller's own layout
reader must accept its installed layout and refuse the nested target. The
candidate takes the CLI tarball and receipt from the same pipeline's
`test:npm-package` job. It checks the source commit, root tree, package job
and hashes, verifies the installed archive with the shared CLI artifact
verifier, then runs the packaged `prepare-checkout-runtime` command against the
clean target checkout. The previous controller and Wizard must retain their
exact container identities and start times through the handoff. The following
guided operations use the compiled code from the verified package in that checkout.

On the 2.1.0 to 2.1.1 and 2.1.1 to 2.2.0 edges, the running predecessor must
recognize the nested source package and resolve its infrastructure paths. The candidate
verifies the predecessor's public image labels and reads its routed Controller
and Wizard metadata before apply, after paired rollback and after restarting
the restored Controller. The successor routes must report the current candidate
build.

The original v2 candidate first runs `fresh-quickstart-prebuilt-first-access`
inside its existing private daemon, before the configured platform starts.
The stage checks the accepted npm artifact and the exact Git source tree,
then invokes the packaged Quickstart and CLI registration commands. A separate
mounted filesystem provides empty live storage. The carrier binds the workspace
with `bind-recursive=disabled` and binds the selected media separately. Storage
validation therefore sees exactly one mount at the selected path. The private
loopback registry serves actual digest-addressed manifests for the prepared
Controller and Wizard images. The installer pulls both through Docker, starts
the real containers and checks their image IDs and the versions served through
the first-access NGINX routes. It authenticates with the generated local
credentials, confirms no configuration is saved, and verifies the authenticated
suggestions endpoint.
Compose builds are disabled, and the image inventory and build cache are
checked against the initial state. The fixture removes its own containers,
storage and image references and verifies the prior daemon inventory before
the configured platform starts. The native result is recorded in
`evidence.freshQuickstart` in the original run.

During installation, the report uses `fresh-quickstart-install-<operation>-failed`
only for an exact allowlisted error in the primary cause chain or a matching
failure from an allowlisted native command. For example,
`fresh-quickstart-install-storage-selection-failed` identifies storage selection
and `fresh-quickstart-install-start-platform-failed` identifies platform startup.
Other install errors report `fresh-quickstart-install-failed`. An outer failure
without a recognized reason uses the recorded fixture phase when available and
`fresh-quickstart-native-failed` otherwise. If cleanup also fails, the report
keeps the primary reason and sets `fixtureCleanup` to `unverified`. When cleanup
is the only failure, the report uses `fresh-quickstart-cleanup-unverified`.

This rehearsal starts at the Quickstart's packaged Node handoff. It uses a
local Git transport and registry, with fixture providers for Ubuntu preflight,
APT and host firewall service installation. A clean Ubuntu host remains the
verification environment for the initial shell handoff, pinned Node acquisition,
APT, systemd and firewall setup, exact public downloads and device UUIDs.
The prebuilt handoff on the restored platform independently checks the
previous release and its transition to the nested checkout.

The stage runs the committed public CLI's actual `plan`, rejected unconfirmed
`apply`, successful confirmed `apply`, and `status`. Apply retains independent
previous-image archives and creates a native matching configuration ZIP and
completed Seed. This needs one additional cold backup of the current service
state: the earlier GitLab migration checkpoint contains the old database and
cannot be that matching pair. The stage reattaches the same owned backup device,
then fully detaches it before recovery. It reuses the preceding registry CI job;
read-only identity, registry-tag, data-sample and runner checks create no extra
jobs or repository commits.
Identity checks reuse the fixture's private API credential while it is valid,
including the final restored-configuration check, then revoke it through the
existing authenticated API. The independent broad fixture oracle uses bounded
REST reads to compare the first ten IDs of each sampled kind and project heads
before replacement, after upgrade, after offline recovery and after restart.
It requires administrator visibility, complete bounded pagination and at most
40 fixture projects; incomplete inventories fail closed. This avoids repeated
Rails startup for credentials and duplicate sampling. The production CLI's
separate Rails samples and all detailed identity assertions remain unchanged.

Before `recover`, both previous image IDs are removed and their original digest
transport is disabled. A one-shot Compose failure interrupts the first native
rollback after its critical journal/lease is retained. Status must show that
checkpoint; the next recover must adopt it, load verified archives and select
durable recovery aliases. Restarting the previous controller in a separate
process must retain those selectors and pass status and data checks. The exact
original fixture configuration and release profiles are restored before the
existing database rollback continues. The final normal controller starts and
passes authenticated Fetch after full physical backup detachment. Failed steps
publish no upgrade success.

Unexpected public plan failures retain a finite, source-owned step code through
the helper diagnostic and candidate report, including settings, lock acquisition
and the checks before the plan directory exists. Known policy and native error
categories keep their existing diagnostics. Step context preserves the original
exception and never serializes its message, arguments, output or private paths.
An early failure does not create a journal in an unvalidated directory; later
failures retain the existing failed preflight state. The existing offline
fixtures verify both boundaries without another platform scenario.
Known storage refusal lines are reduced to a committed finite code before a
generic plan wrapper can hide the inner failure; arbitrary output is discarded.

A bounded 512-MiB/one-CPU helper uses the declared candidate image and its pinned
Node runtime. Its thin Node entry invokes the production public-upgrade service;
only publication transport and disposable host facts use fixture providers.
Docker/Compose transports are thin Node adapters backed by a test-only Nest module.
Storage launchers, validation containers and inner storage helpers inherit these
adapters only after their image, command and ownership inputs match the declared
fixture. Native storage checks, data mounts and saved configuration remain unchanged.
Preparation copies the
exact candidate's Node binary, compiled application, Docker/Compose binaries, musl
loader and declared C++/GCC libraries with native filesystem APIs. The copied fixture
runtime retains the complete `dist/`, dependencies and packaged assets, including
the compiled native child entries, plus the exact `infrastructure/gitlab/security-release.json`.
Read-only mounts
supply that runtime at an explicit path in both the helper and historical
controller; no Node installation in the old image is assumed. The existing runtime
probes load the copied interpreter and full public-upgrade Host entry in both images
before controller replacement. The existing local contract executes a relocated copy
through the real source launcher.
An unexpected candidate Node library dependency fails preparation. Offline tests
cover transport behavior; successful runtime probes and the full candidate gate
are still required to establish that this runtime closure works in those images.
Its mounts belong only to the private daemon. Committed test adapters model
Ubuntu/systemd and the host mount view, plus the not-yet-published target's
public metadata and exact digest-to-prepared-image transport. Target config
digests come from hashed config blobs in the already saved image archives. Real
public authority validation, source checks, backup, updater, leases, journals and
recovery run unchanged. Previous-digest mapping stays disabled during archive
recovery. Synthetic future publication inputs are never exported as release
evidence. This fixture does not establish real systemd scheduling or verify a
future public upload; production host and publication checks remain mandatory.
Offline contracts verify the adapter boundaries; only the full native candidate
stage supplies upgrade acceptance evidence.

## Postdeployment guided preview acceptance

The [operator preflight tool](GUIDED_PREVIEW_ACCEPTANCE.md) checks explicit private
System Beta settings against a selected local controller. It is read-only and
rejects `--apply`. The disposable fixture seam never runs on a user installation.
A successful plan does not establish native acceptance.

### Fresh-host and restored-host coverage

The original host runs runner registration idempotency, a new registry build/push/pull/run
pipeline, and a deliberately failing pipeline whose delivery job must stay skipped.
The restored host retains native GitLab readiness and runner verification, compares the
saved runner database ID, authentication-token fingerprint and immutable image ID, and runs the
original registry-blob pipeline. Fresh-host recovery reconstructs manager directories;
the new manager's valid system ID may differ from the original host. Its identity must
remain stable across the restored host's configuration Push/restart and later same-host
upgrades. The existing registry job must run on that current manager. The restored host
does not repeat the original host's generic project
creation and failure pipeline. The original successful pipeline identity remains the
backup oracle; the restored blob job records its own actual pipeline and job IDs.

The existing `restored`, `upgraded` and `rollback` registry probes put distinct fixed
phase markers in their CI files. Each probe writes a real commit even when database
rollback restores an earlier CI file. The three checks retain their existing stages,
jobs, pipeline authorization and timeouts; the original build tag and successful-pipeline
oracle remain unchanged.

Both owned hosts apply the prepared-image pull policies after manager creation.
The guided HTTPS scenario also reapplies its public test-CA job bind and environment.
These disposable test adapters leave installed product runner defaults unchanged.
Migration and rollback pass their independently verified runner image to the same
registry check; runner ID, credential and current-host manager identity stay strict.
Failed registry jobs retain bounded pipeline/job metadata and fixed diagnostic codes;
raw job traces and credentials are not written to acceptance receipts.

Cold restore, GitLab migration, paired public upgrade and rollback keep their separate
state-transition checks. Unit and component contracts cover rejection and cleanup paths;
they do not replace native recovery, registry authentication or actual migration jobs.
