# Accepted product releases

System uses **MAJOR.MINOR.PATCH**, tagged `vX.Y.Z`, following
[Semantic Versioning](https://semver.org/): incompatible public configuration,
backup, API or installation contracts require a major version; compatible
features use a minor version; compatible fixes/security fixes use a patch version.
A database migration can need downtime and a checkpoint even when its operator
contract remains compatible. Release notes must declare migration and recovery
requirements; SemVer alone does not prove an arbitrary upgrade safe.

**1.0.0 is the initial supported product baseline.** Historical commits and image
publications retain their original identities. `VERSION` and the
[maintained changelog](https://github.com/kihyoun/system/blob/master/CHANGELOG.md)
are reviewed with each intended release. Failed candidates, retries and ordinary
pipeline executions do not acquire new versions. If a source/image attempt already
owns a version, a different accepted attempt requires a new reviewed version.

## Public release contents

[GitHub Releases](https://github.com/kihyoun/system/releases) present the result of
the trusted GitLab workflow. The public code mirror and Docker Hub remain the
source and image distribution paths. GitHub Actions is not part of publication.
Each stable release provides:

- A create-only GitHub presentation tag pointing at the exact mirrored accepted
  System commit, plus user-facing notes from the reviewed changelog.
- `system-release-vX.Y.Z.json` and its SHA-256 sidecar: the exact System commit,
  source tree and Wizard source identity; matching public controller/Wizard references,
  immutable manifest/config digests and accepted image IDs; same-attempt evidence
  hash and tested host compatibility; installation/upgrade/recovery links.
- `quickstart.sh`, bound to that release tag, and `release-notes.md`.

The public manifest format remains `system-accepted-release-v1`. Releases from the
shared repository explicitly declare `sourceLayout: system-monorepo-v2` and the
exact `wizardSourceTree`. Historical releases record the separate Wizard gitlink.
All data comes from the accepted same-pipeline candidate, Docker Hub publication
and matching source-publication evidence. Raw internal receipts, private registry URLs,
configuration, Seeds, credentials and operating logs are not release assets.
Metadata and checksum are both obtained from the trusted GitHub release; their
checksum detects inconsistent transfer, not an independent signing identity.

The verifier also accepts `system-monorepo-v1` for releases with the regular Wizard tree at `wizard/`. The v2 layout binds the tree at `apps/wizard/`.

Example retrieval for an explicitly selected version:

```bash
curl -fLO https://github.com/kihyoun/system/releases/download/v1.0.0/system-release-v1.0.0.json
curl -fLO https://github.com/kihyoun/system/releases/download/v1.0.0/system-release-v1.0.0.json.sha256
sha256sum -c system-release-v1.0.0.json.sha256
```

For the historical 1.0.0 release, check out the manifest's `source.revision` and
initialize its pinned submodule:

```bash
git clone https://github.com/kihyoun/system.git
cd system
git checkout --detach v1.0.0
git submodule update --init --recursive
git rev-parse HEAD HEAD^{tree}
git ls-tree HEAD wizard
```

Compare these outputs with the manifest. Historical GitHub source archives omit
Wizard submodule contents; they are not a complete recursive checkout. Retained
Wizard release refs make the pinned gitlink publicly retrievable without changing
the Wizard default branch.

For shared-source releases, check out the exact recorded System revision. Compare
the reported `wizardSourceTree` with `git rev-parse HEAD:wizard` for
`system-monorepo-v1` or `git rev-parse HEAD:apps/wizard` for `system-monorepo-v2`.

Install a fresh host using [Quickstart](QUICKSTART.md), which prepares its runtime.
For the explicit path, complete [host runtime preparation](../Prepare-Host.md#prepare-the-host-operations-runtime)
first, then pass the manifest's
`images.controller.reference` and `images.wizard.reference` to
`system-bootstrapper install --controller ... --wizard ... --release-metadata ...`.
The native installer verifies exact source and pulled image identity. References
alone do not preserve image payloads: retain verified image archives or make sure
public/private registries remain recoverable for the required recovery period.

## Trusted publication and retry behavior

The protected default-branch pipeline reads `VERSION` from the accepted commit.
It publishes both tested images under `vMAJOR.MINOR.PATCH` and the existing
`sha-<commit>-job-<candidate-job>` tag. For example, a release with `VERSION`
equal to `2.1.0` uses `systembootstrapper/system:v2.1.0` and
`systembootstrapper/wizard:v2.1.0` in the official repositories. Installation,
upgrade and recovery use the manifest digests in the accepted release metadata.
Existing public releases retain their original tags.

Run `system-bootstrapper runtime-version` on the installed host to see the
semantic version from the active Controller image. An unavailable version is
reported as `null`. The Wizard footer also shows its own build revision and
UTC build time. The CLI package identifies itself with `system-bootstrapper --version`.

The two repositories are checked for conflicting tags before the first push.
A retry finishes missing tags after verifying any tags already present. A new
candidate with a different digest needs a new reviewed version. GitLab serializes
the project's publishers. On both destination repositories, protect semantic
and candidate tags against writers outside this project with the immutable-tag
pattern `^(v[0-9]+\.[0-9]+\.[0-9]+|sha-[a-f0-9]{40}-job-[0-9]+)$`.
See [Docker Hub tag mutability settings](https://docs.docker.com/docker-hub/repos/manage/hub-images/immutable-tags/).

The required component, browser, candidate image and disposable platform checks,
reviewed merge, post-merge checks, public image copy and source mirror remain in
GitLab. The protected native default-branch `deploy:github-release` job runs after
those jobs; it verifies their exact pipeline/source/artifact ownership through the
GitLab API and anonymously checks public source and image availability. It copies
no images and performs no rebuild. Any existing GitLab version-tag pipeline gates
remain unchanged. The GitHub-only presentation tag creates no GitLab tag pipeline.

The publisher uses a serialized resource group. It creates a draft, uploads
consistent assets, publishes it, and verifies anonymous retrieval. A retry reuses
only a tag at the identical commit, identical release fields and byte-identical
assets; it refuses reassignment or replacement. Interrupted drafts can be completed
by retrying the same attempt. A published version cannot gain missing/replacement
assets. Enable GitHub immutable releases and registry immutable discovery tags as
additional server-side protection against writers outside this workflow.

Configure these protected variables on trusted GitLab runners:

- `GITHUB_RELEASE_PUBLISH_ENABLED=true`, plus the existing Docker Hub and GitHub
  backup enable flags and credentials. Separate Wizard-source publication is
  required only for historical gitlink releases.
- `GITHUB_RELEASE_REPOSITORY=kihyoun/system` (or the operator's public mirror).
- `GITHUB_RELEASE_TOKEN_FILE`: external mode-0600 file containing a scoped GitHub
  token with Contents write access to only the release repository. A protected
  masked `GITHUB_RELEASE_TOKEN` is the fallback. File selection has precedence.
- `SYSTEM_RELEASE_GITLAB_TOKEN_FILE`: external mode-0600 scoped GitLab `read_api`
  token for the source project; protected masked `SYSTEM_RELEASE_GITLAB_TOKEN`
  is the fallback. SSH mirror credentials cannot publish through the release API.

Keep both tokens unavailable to untrusted MR code and outside the checkout and
artifact paths. Missing credentials fail closed. No existing mirror SSH key is
assumed to be a usable API token. Public metadata never embeds these credentials.

## GitLab operational artifact retention

Use the [cleanup guide](operations/cleanup.md) to preview which internal job
artifacts and candidate registry tags are eligible for removal. Cleanup protects
the latest verified public release, current development, active jobs,
publication retries and recorded recovery dependencies. It requires evidence
from the selected project before removing anything. GitLab manages when deleted
registry blobs actually release disk space.

GitLab's job list and job-detail API can return the same artifact descriptors
in different orders. Starting with 2.1.1, cleanup compares their exact contents
in a stable order. Cleanup retains an archive when descriptors share a type
and filename. A change to artifact identity or dependencies during revalidation
stops the affected removal. Review the report and run a fresh inventory after
reconciling the resource.

Before a scheduled Harvest, preview source-project retention with
`system-bootstrapper cleanup --scope artifacts,registry --dry-run`. Review
the eligible artifacts and tags and the reported protected recovery dependencies.
Run the same command with `--apply` during the chosen maintenance window.
GitLab reclaims eligible data on its own storage schedule. A subsequent Seed
captures the resulting state. Historical Seed generations retain their original
contents and remain independently verifiable.

### GitLab cleanup access

Ordinary CI jobs use their GitLab job token to read job state. Grant
`READ_JOBS` through the project's fine-grained job-token permissions where
supported. When GitLab cannot confirm a prior job's state, cleanup retains its
resources.

### Protected maintenance setup

1. Select the source project by its numeric GitLab ID and run from its reviewed
   default-branch checkout. Provide `SYSTEM_CLEANUP_GITLAB_API` as the GitLab
   HTTPS API base including `/api/v4`, and
   `SYSTEM_CLEANUP_GITLAB_PROJECT_PATH` as its namespace and project, such as
   `example/platform`.
2. Set `GITHUB_RELEASE_REPOSITORY` to the public publisher's `owner/repository`.
   Create a GitLab project access token with the project's Maintainer role and
   `api` scope. For host use, put it in a private regular file readable only by
   the cleanup user and set `SYSTEM_CLEANUP_GITLAB_TOKEN_FILE` to its absolute
   path.
3. Record dependencies on internal images and CI receipts from staged
   promotion, active environments, verified recovery checkpoints and operator
   investigations. Use an empty array for a field only after reviewing its
   dependencies. For host use, set `SYSTEM_CLEANUP_RETAIN_FILE` to the absolute
   path of a private regular file containing a manifest like this one.

   ```json
   {
     "format": "system-ci-retention-v1",
     "projectId": 123,
     "revisions": [],
     "pipelineIds": [],
     "jobIds": [],
     "digests": []
   }
   ```

   Use numeric pipeline and job IDs, full System commit IDs, and
   `sha256:<digest>` image manifest digests. Maintain this file alongside the
   corresponding recovery and promotion records. Keep the dependency file
   synchronized with changes to those operations. Review the dry run before
   starting manual deletion.
4. For GitLab CI, create the protected, masked and hidden variables
   `SYSTEM_CLEANUP_GITLAB_TOKEN` and `SYSTEM_CLEANUP_RETAIN_JSON` with type
   **Variable**, disabled expansion and exact environment scope
   `operational-retention`. Store the project token and compact, single-line
   manifest respectively. Keep debug tracing and service debug logging
   disabled. Select one input transport per job. A runner that supplies both
   inputs through private files can continue to use the two absolute file
   selectors. File selectors require private permissions on the supplied files.
5. Use an authorized, protected default-branch push or schedule. The job first
   verifies the token and inventories artifacts and registry tags in a strict
   dry run. Both inventories must be available for the apply command to start.
   Apply repeats inventory and revalidates identity and dependencies before
   removal. The job publishes separate `manual-dry-run-JOB_ID.json` and
   `manual-JOB_ID.json` reports. For post-publication cleanup, the job follows
   the enabled publication jobs so the new Current and its dependencies are
   visible. Restrict who can start maintenance and update retained dependencies.

## Upgrade and rollback

### Guided native upgrade

The direct predecessor for 2.2.0 is the published 2.1.1 release. Use the
[2.2.0 staging procedure](../Prepare-Host.md#stage-220-while-211-is-running)
to verify the target CLI and checkout while the installed Controller and
Wizard continue to run. The planned transition replaces the two images
together and preserves the selected GitLab and Runner images. The target
must supply its accepted predecessor evidence before planning.

For earlier transitions, use the corresponding staging procedure for
[2.1.1](../Prepare-Host.md#stage-211-while-210-is-running) or
[2.1.0](../Prepare-Host.md#stage-210-while-201-is-running).
Use the staged `A_NODE`, `TARGET_CLI` and `TARGET_CHECKOUT` for each step.
Set `TARGET_VERSION` to the target of that step. Installations on 1.2.0 must
complete the published 2.0.1 transition first. An installation on 2.0.0 has no
declared path to these releases.

The guide resolves the published release and recovery evidence, plans any
declared GitLab prerequisite, and records the exact inputs in a private directory under
`PERSISTENT_DIR/recovery/guided-upgrades`. Select new ZIP filenames on the
configured Seed filesystem and reserve a maintenance window.

```sh
TARGET_VERSION=2.2.0
"$A_NODE" "$TARGET_CLI" upgrade guided \
  --checkout "$TARGET_CHECKOUT" --persistence-env /etc/system-bootstrapper/persistence.env \
  --plan-dir "/var/lib/system-bootstrapper/platform/recovery/guided-upgrades/to-$TARGET_VERSION" \
  --target "$TARGET_VERSION" --backup-file "/mnt/backup/configuration-before-$TARGET_VERSION.zip" \
  --post-backup-file "/mnt/backup/configuration-after-$TARGET_VERSION.zip"
```

Review the returned plan and its `confirmPlanSha256`. Apply only that approved
transition. The paired update retains a matching configuration-and-Seed pair
and the previous Controller and Wizard images. On a path with a declared
GitLab migration, the guide first verifies a separate configuration-and-Seed
pair and a GitLab cold rollback checkpoint. It then verifies the new GitLab
runtime before planning the paired update. Reserve space for both pairs on
that path.

```sh
"$A_NODE" "$TARGET_CLI" upgrade guided --operation apply \
  --checkout "$TARGET_CHECKOUT" --persistence-env /etc/system-bootstrapper/persistence.env \
  --plan-dir "/var/lib/system-bootstrapper/platform/recovery/guided-upgrades/to-$TARGET_VERSION" \
  --confirm-plan REVIEWED_PLAN_SHA256
```

The guide uses the installed GitLab automation authority initialized by
`gitlab-credentials`. It obtains a short-lived `read_api` credential for instance
readiness and data checks. The owner of the automation account needs instance
read visibility for runner managers and the sampled records. The guide keeps
only issuance and revocation evidence on disk and verifies revocation when
the read scope ends. [GitLab access-token scopes](https://docs.gitlab.com/security/tokens/access_token_scopes/)

Use the same staged CLI, checkout, persistence selector and plan directory with
`--operation status` to inspect progress after an interruption. Its GitLab
recovery details include the retained checkpoint SHA-256 when available. For a credential
receipt still marked requested or issued, use `--operation recover-credential`
and provide the approved plan hash if planning had completed. A lost response
requires exact GitLab ownership and revocation evidence before another temporary
credential can be issued. If the guide stopped before producing a plan, inspect
its retained directory and select a new directory for a fresh plan.

Use `--operation recover-paired` with the approved plan hash to restore the
previous Controller and Wizard. For 2.1.1 to 2.2.0 this is the platform rollback.
For a path that separately migrated GitLab, settle the paired boundary first.
Then use `--operation recover-gitlab` with the approved plan hash and
`--confirm-checkpoint CHECKPOINT_SHA256` to apply the independently verified
cold rollback. The GitLab recovery restores the cold data before starting its
previous image. Keep both checkpoints available on that path.

If GitLab is still starting after a backup, wait until an authenticated read
succeeds. Check the credential receipt and reconcile any outstanding credential
before retrying. The guide records the paired recovery attempt once it has the
read credential. Before loading the first verified recovery image, the native
updater records which operation owns the rollback. After an interruption, use
`--operation recover-paired` with the same plan hash. If the guide reports
`guided-paired-recovery-unconfirmed`, preserve the checkpoint, operation journal
and lease records so the last confirmed step can be inspected.

After runtime verification, the result reports the upgrade and post-upgrade
backup independently. Omit `--post-backup-file` in the plan to defer the backup,
or create or retry it later with `--operation backup`, the approved plan hash
and a new `--post-backup-file`. A failed backup leaves the verified release
result intact. Inspect any unconfirmed backup operation before retrying.

### Earlier release procedures

Publication never upgrades an existing installation. Quickstart remains the
fresh-install path; rerunning it or pulling Git is not an upgrade. The Wizard
Docs release chapter provides manual installed-version and target-version
selectors without Sync. Selection is informational and runs no command.

The initial declared transition is **1.1.3 → 1.2.0**, for an unmodified official
controller/Wizard pair on Ubuntu 24.04 / 26.04 x86_64. It changes those two images
and the retained release selection. Core containers can also be recreated when
the target applies updated Compose policies, including log limits. GitLab, databases, runners, NGINX,
application projects, domains and storage selections remain selected. The target
must publish matching transition evidence before CLI preflight accepts it.
Unknown releases, changed image/source identities, private Wizard substitutions,
downgrades and undeclared service/database transitions fail before maintenance.
No required database stop is implied by compatible product version numbers.

The following example belongs to the **historical 1.2.0 checkout**. Its Python
entry remains in that exact tag; it is not part of the 2.0 runtime. Use the
version-specific commands for each required stop. For 2.0, prepare the native
CLI runtime and complete the separately reviewed
[GitLab migration](#native-upgrade-from-120-to-201) before the paired release phase.

1. Obtain the selected target release source and its exact Wizard gitlink. Keep
   the old checkout and recovery inputs separately available. Use the version
   whose public metadata and publisher you deliberately trust.

```bash
git clone https://github.com/kihyoun/system.git system-upgrade
cd system-upgrade
git checkout --detach v1.2.0
git submodule update --init --recursive
```

2. Reserve a maintenance window and wait for running jobs, pending platform
   operations and GitLab background migrations to finish. Avoid repository or
   account changes between plan and acceptance: read-only operational samples
   compare up to ten existing projects/repository heads, users, issues, merge
   requests and registry records. These samples complement preserved mount,
   image and configuration checks; they do not enumerate every user record.
   The host requires at least 8 GiB RAM and 8 GiB additional free space on both
   live recovery storage and Docker storage. Native Harvest separately checks
   the explicitly selected backup filesystem, UUID and required capacity.

3. Attach that backup medium and select a new configuration ZIP filename on it.
   Replace every example path below with your own. Use the existing private
   storage selector and a mode-0600 API-token file for **your installation**, with
   permission to read its runners and managers. No publisher GitLab account,
   API token or private artifact access is needed. The plan fetches and verifies
   the public target pair before dependent maintenance, validates current source
   and image identities, checks routes, authenticated Fetch, idle operations,
   migration prerequisites and runner contacts, and prints impact and recovery.

```bash
sudo python3 bootstrapper/upgrade-release.py \
  --target 1.2.0 \
  --persistence-env /root/system-storage.env \
  --plan-dir /var/lib/system-bootstrapper/platform/recovery/public-upgrades/to-1.2.0 \
  --backup-file /mnt/backup/configuration-before-1.2.0.zip \
  --token-file /root/system-api-token
```

Idle runner contacts can have cached timestamps. If a matching manager is online
but its contact predates the baseline, the native verifier runs the official
`gitlab-runner verify --config /etc/gitlab-runner/config.toml` inside that existing
container, limited to 15 seconds within the readiness deadline. It then rereads
the API and still requires the retained identity, online status and contact after
the baseline. This checks authentication of the saved configuration without
registration, configuration changes or a new job. The receipt records
`authenticationProbeCount` and `jobExecutionChecked=false`: running poller activity
and job execution are outside this check. The isolated platform candidate verifies
real CI execution before publication.

A failed read-only preflight remains inspectable through status. After correcting
its prerequisites, repeat planning in the same directory only when status says
failed and no reviewed plan or updater checkpoint exists. If a lost process left
a checking attempt, retain that directory and select a new plan directory. Native
lease checks still refuse active or unfinished operations; do not delete leases.

Official upgrades require the exact runtime image IDs recorded by publication.
Docker image stores can report a manifest digest or config digest as the local
image ID; those digests are verified separately. An installation whose local ID
differs from the recorded accepted ID fails closed, even if fresh installation
accepted that store's identity. Use the documented source/recovery workflow for
different IDs. The CLI does not convert image stores; changing metadata or runtime
selectors does not reconcile this limitation.

4. Review the complete plan and its SHA-256. Replace `PLAN_SHA256` with the
   exact printed hash; apply refuses a missing or different confirmation. It
   rechecks the publication and retained configuration, retains the previous
   controller/Wizard image payloads, then performs the existing coordinated backup, and verifies the exact configuration ZIP against its
   completed Seed generation and manifest. Missing media fails explicitly;
   there is no backup fallback directory on the system disk. Both backup inputs
   must remain independently accessible. Prior controller/Wizard image payloads,
   public provenance, selection files and native update checkpoints are retained
   beneath the selected live recovery directory before the paired update starts.

```bash
sudo python3 bootstrapper/upgrade-release.py --operation apply \
  --persistence-env /root/system-storage.env \
  --plan-dir /var/lib/system-bootstrapper/platform/recovery/public-upgrades/to-1.2.0 \
  --token-file /root/system-api-token \
  --confirm-plan PLAN_SHA256
```

5. The cold matching backup pauses GitLab and later resumes it; the paired
   update restarts controller/Sync and Wizard; core containers (including GitLab,
   proxies and runner managers) can also be recreated when target Compose policies change. Existing jobs must finish first.
   Duration depends on data and host performance; there is no fixed downtime
   promise. The existing updater owns live-state leases and rollback checkpoints.
   Completion requires saved configuration and authenticated Fetch equality,
   expected service/mount identities, management routes, registry authentication,
   fresh runner-manager contacts and matching read-only data samples. The private
   operation records the exact accepted version/source; retain all verification
   and recovery inputs until you accept the result. Consumers do not run the
   development platform test suite on their installation.

6. After interruption, inspect status before taking further action. A backup
   that failed before the controller updater started must be inspected through
   the retained coordinated-backup operation; resolve its native status and
   leases before creating a new plan. When an updater checkpoint exists, recover
   verifies and loads the retained prior image payloads and invokes the existing
   paired rollback, including its owned interrupted-lease recovery. Never delete
   active leases or run an old database image against migrated data.

```bash
sudo python3 bootstrapper/upgrade-release.py --operation status \
  --persistence-env /root/system-storage.env \
  --plan-dir /var/lib/system-bootstrapper/platform/recovery/public-upgrades/to-1.2.0
sudo python3 bootstrapper/upgrade-release.py --operation recover \
  --persistence-env /root/system-storage.env \
  --plan-dir /var/lib/system-bootstrapper/platform/recovery/public-upgrades/to-1.2.0 \
  --token-file /root/system-api-token \
  --confirm-plan PLAN_SHA256
```

Docker archives preserve image IDs but may lose registry digest selectors.
Recovery therefore saves verified `system-bootstrapper-recovery:…` aliases in
`BOOTSTRAPPER_IMAGE` and `WIZARD_IMAGE`, with a private image-ID receipt. This
also lets the previous controller start offline after reloading its saved
configuration. All other configuration bytes remain unchanged. The original
configuration and release selectors stay in the controller checkpoint; status
reports that original configuration path and the deliberate recovery selector
mode. Before another official upgrade, pull the original controller and Wizard
digest references from that checkpoint, verify their recorded image IDs, and
restore those two selectors through the normal configuration workflow. Do not
replace any other current setting or delete the retained recovery inputs.

The current graph also declares **1.2.0 → 2.0.0** and **1.2.0 → 2.0.1**, each including a GitLab database
migration before the paired controller/Wizard update. A container rollback cannot
reverse a database migration. Declared service transitions use the existing
[GitLab migration and cold-checkpoint recovery](HANDBOOK.md#5-evolving-a-running-system)
with required intermediate versions and independently retained recovery inputs;
the public CLI rejects unimplemented transition kinds. Full
[configuration and Seed recovery](RECOVERY_CONTRACT.md) remains the fresh-storage
recovery path. A graph path with intermediate releases is shown in order; apply
requires the first intermediate release's own checkout, new backup and separately
confirmed plan, then repeats for the next stop. It never jumps to the final tag.

Unchanged official source builds without a release-selection receipt and modified
forks use the existing accepted-successor workflow: merge upstream, resolve
conflicts, build and test their own successor, and deliberately promote it with
its native evidence. Public official-release evidence cannot authorize local
modifications or infer a missing source identity.

The public manifest binds `system-upgrade-vX.Y.Z.json` by SHA-256. That
allowlisted provenance includes the exact source/image identities, successful
same-attempt required jobs, original evidence hash, storage/migration proof and
tested transition. Raw logs, private registry addresses and configuration are
excluded. Trust comes from the explicitly selected publisher repository over
HTTPS and its reviewed publication workflow. Hashes establish a consistent
publication; a checksum alongside its payload is not an independent signature.
No consumer check disables the publisher's native merge or acceptance gates.

Maintain `infrastructure/releases/upgrade-paths.json` with each supported release. Add only
explicitly exercised ascending edges, prerequisites, ordered steps and the named
candidate stage; preserve mandatory intermediate releases. The CLI and offline
Wizard bundle use this same metadata. Export the Docs bundle, review English,
German and Korean content, run metadata/UI and failure/recovery checks, then run
the existing candidate's targeted previous-public-release transition. Previous
images are obtained from their public metadata, not maintainer-owned pins. The
publisher refuses an edge without matching passed runtime transition evidence;
changing metadata does not manufacture compatibility.

### Native upgrade from 1.2.0 to 2.0.1

Use a clean official 1.2.0 installation, supported Ubuntu x86_64 and the matching
configuration/Seed backup. Wait for active jobs and unfinished background
migrations. Keep the old accepted release and recovery tools independently
available. Select your own storage, domains and private installation API token.
The following paths are examples; substitute the actual persistent root and
mounted backup filesystem throughout.

Fetch the exact target and prepare its verified offline runtime before downtime.
The current Wizard is part of the System tree; this tag needs no Wizard submodule.

```bash
git clone https://github.com/kihyoun/system.git system-upgrade-2
cd system-upgrade-2
git checkout --detach v2.0.1
sudo bash tools/quickstart/quickstart.sh --runtime-only v2.0.1
test ! -e dist && test ! -e node_modules && test ! -e assets && \
sudo cp -a /opt/system-bootstrapper-runtime/cli/node_modules/@systembootstrapper/cli/dist dist && \
sudo cp -a /opt/system-bootstrapper-runtime/cli/node_modules/@systembootstrapper/cli/node_modules node_modules && \
sudo cp -a /opt/system-bootstrapper-runtime/cli/node_modules/@systembootstrapper/cli/assets assets
```

Prepare validates the public metadata/provenance and installed release, then
pulls the accepted helper and the six exact GitLab/Runner/Helper pins before
maintenance. It does not upgrade services. No publisher account or private
pipeline artifact is required. Plan prints a GitLab plan hash; inspect it and
replace `GITLAB_PLAN_SHA256` before promote. The accepted target helper runs the
shared Nest migration services while the previous controller stays selected.

```bash
sudo system-bootstrapper gitlab-upgrade \
  --operation prepare --checkout "$PWD" --target 2.0.1 \
  --persistence-env /etc/system-bootstrapper/persistence.env \
  --directory /var/lib/system-bootstrapper/platform/configuration/gitlab-prerequisites/to-2-0-1
sudo system-bootstrapper gitlab-upgrade \
  --operation plan --checkout "$PWD" \
  --persistence-env /etc/system-bootstrapper/persistence.env \
  --directory /var/lib/system-bootstrapper/platform/configuration/gitlab-prerequisites/to-2-0-1
sudo system-bootstrapper gitlab-upgrade \
  --operation promote --checkout "$PWD" --confirm-plan GITLAB_PLAN_SHA256 \
  --persistence-env /etc/system-bootstrapper/persistence.env \
  --directory /var/lib/system-bootstrapper/platform/configuration/gitlab-prerequisites/to-2-0-1
```

Retain the returned `checkpointDir` and `checkpointSha256`; the former is the
host directory passed to the paired plan below. Inspect the GitLab operation with
status before proceeding. The paired plan validates the completed checkpoint,
actual migrated images/version and published transition evidence. Apply retains
controller/Wizard recovery payloads and takes the coordinated matching backup.
Inspect this separate plan and replace `PAIR_PLAN_SHA256` explicitly.

```bash
sudo system-bootstrapper upgrade \
  --checkout "$PWD" --target 2.0.1 \
  --persistence-env /etc/system-bootstrapper/persistence.env \
  --plan-dir /var/lib/system-bootstrapper/platform/recovery/public-upgrades/to-2.0.1 \
  --gitlab-checkpoint /var/lib/system-bootstrapper/platform/configuration/gitlab-upgrades/public-to-2-0-1 \
  --backup-file /mnt/backup/configuration-before-2.0.1.zip \
  --token-file /root/system-api-token
sudo system-bootstrapper upgrade \
  --operation apply --checkout "$PWD" --confirm-plan PAIR_PLAN_SHA256 \
  --persistence-env /etc/system-bootstrapper/persistence.env \
  --plan-dir /var/lib/system-bootstrapper/platform/recovery/public-upgrades/to-2.0.1 \
  --token-file /root/system-api-token
```

Completion requires the same native verification described above. Keep the
preparation directory, both checkpoints, configuration ZIP and Seed. Inspect
status after interruption; never delete a lease to retry.

```bash
sudo system-bootstrapper upgrade \
  --operation status --checkout "$PWD" \
  --persistence-env /etc/system-bootstrapper/persistence.env \
  --plan-dir /var/lib/system-bootstrapper/platform/recovery/public-upgrades/to-2.0.1
sudo system-bootstrapper gitlab-upgrade \
  --operation status --checkout "$PWD" \
  --persistence-env /etc/system-bootstrapper/persistence.env \
  --directory /var/lib/system-bootstrapper/platform/configuration/gitlab-prerequisites/to-2-0-1
```

For paired interruption use `system-bootstrapper upgrade --operation recover`
with the same plan directory, private token and `--confirm-plan PAIR_PLAN_SHA256`.
It restores the previous controller/Wizard pair and explicitly does not rewind
GitLab. If database rollback is also required, first complete that paired recovery,
then use `system-bootstrapper gitlab-upgrade --operation rollback` with the same
preparation directory, `--confirm-checkpoint GITLAB_CHECKPOINT_SHA256` and
`--paired-checkpoint /var/lib/system-bootstrapper/platform/recovery/controller-updates/to-2.0.1`.
The helper verifies the completed paired recovery before accepting the recreated
old controller. Before a completed GitLab checkpoint exists, the separate
`--operation abort --confirm-plan GITLAB_PLAN_SHA256` resumes the old generation.
Database rollback discards writes after the cold checkpoint. Preserve the offline
runtime and accepted helper image; recovery does not download or rebuild them.
