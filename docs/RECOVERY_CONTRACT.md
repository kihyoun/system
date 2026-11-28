# Configuration and Seed recovery

Before native host installation, start/stop, persistence checks or recovery,
complete [host runtime preparation](../Prepare-Host.md#prepare-the-host-operations-runtime).
Fresh Quickstart prepares Node and operations automatically. Manual/source and
replacement-host paths must prepare or restore them first; `--install-host`
installs native host dependencies, not the missing operations runtime. Keep the
verified Node installation, `dist`, `node_modules` and `assets`
available offline before maintenance.

The recovery inputs remain separate: a Wizard configuration backup, a completed
Harvest Seed, and the recorded System source with its Wizard tree. New monorepo
releases use the ordinary `apps/wizard/` directory; historical gitlink releases also
require their exact separate Wizard commit. Configuration is not copied into Harvest, and no service-data download
is provided by the Wizard.

The Wizard imports literal shell assignments, including single/double
quotes, escaped metacharacters and equals signs. Backup preserves unmodelled
runtime settings in `main.runtimeOptions` / project `runtimeOptions`, including
image references and host port bindings. JSON and ZIP exports contain secrets;
protect them as you protect the running configuration. Shell expressions requiring
expansion or execution are rejected; provide their literal resolved values instead.
The original Cube header and its strict format validation remain unchanged.

## Recovery metadata travels with the configuration

Normal JSON backup includes `recovery`; ZIP includes the same object in
`bootstrapper.json` and `recovery.json`, plus a short `RECOVERY.md` guide. The
versioned format is `system-configuration-recovery-v1`. The repository-owned
`apps/wizard/scripts/export-configuration.ts` executes the same Wizard model used by
Fetch/Backup, including an authenticated Fetch response's `recoveryObservation`
when available. Existing JSON/ZIP backups without these entries remain usable.

Metadata records a fresh backup timestamp and the exact saved controller, Wizard,
GitLab and Runner image settings, including explicitly unspecified settings. It
separates these from a timestamped authenticated runtime observation of running
containers and their immutable image IDs/repository digests/source labels.
A disconnected/offline export without an accompanying observation reports unknown
runtime identity; it never substitutes `latest`, invents a revision or claims that
saved settings were observed running. Source/release identities absent from image
labels/accepted selection remain unknown. A previously fetched observation keeps
its own observation time and may be older than the edited configuration.

Metadata is data only. Open does not apply its image, source, Seed or storage fields
to operational configuration. Push imports the existing ENV settings and project
files; descriptive metadata cannot start a migration or select another runtime.
The exact Cube and all runtime options continue to round-trip. Re-export after Open
retains one `importedBackup` record marked `imported-unverified`, with the original
backup timestamp and descriptive version evidence; this is historical data, not a
fresh observation. It cannot select a runtime or retain an asserted Seed match.

Read `recoveryTools.minimumSystemProductVersion` when selecting the recovery
controller. Ordinary configuration ZIPs require `1.0.0` or later. A coordinated
ZIP carrying a System Beta binding requires `2.1.0` or later to restore that
authorization. Select an accepted controller with support for the selected Seed. Older controllers can reject `recovery.json` / `RECOVERY.md` during native
restore. This requirement is separate from the backup's saved runtime pins:
importing old configuration and exporting a new bundle does not upgrade its runtime.
Obtain the compatible tool checkout/controller independently; do not blindly use an
old saved controller as the restore helper or substitute images in configuration.

Ordinary configuration-only exports do not infer a Seed generation or manifest from the configured backup directory.
Each configuration-only export explicitly requires a matching completed Seed:
check its generation, manifest, timestamp and exact harvested GitLab image before
recovery. An older Seed and newer configuration can be incompatible. Preserve the
bundle and Seed independently; neither implies the other is present or verified.

The explicit [coordinated backup workflow](COORDINATED_BACKUP.md) captures stable
configuration and completes native Harvest under shared operation leases. Its
normal configuration ZIP includes an association with that exact completed Seed.
It still produces two separate recovery inputs; downloading and independently
storing the ZIP remains necessary. Imported metadata does not establish a fresh
Seed match or authorize recovery.

For a recorded accepted product release, retrieve its
[public release metadata](RELEASES.md) and fetch that exact source commit with the
recorded Wizard tree, or exact separate Wizard commit for a historical gitlink release. For a source-built/private runtime, retain its source
and verified image payloads independently. Pull exact immutable references or load
verified archives before recovery; a reference is not a saved image. The native
private-Wizard recovery path below can pull a matching image from the restored
registry, whose payload must exist in the matching Seed. Do not rebuild a missing
immutable private image and describe it as the same tested image.

## Choose the working directory and backup target

Live working data and Seed backup storage are independent. Fresh installations
use local working data on the system disk; an external target is required only
while making or reading a backup. Put the host-owned selectors in a mode-0600
file, for example `/etc/system-bootstrapper/persistence.env`:

```sh
PERSISTENCE_MODE=local
PERSISTENT_DIR=/var/lib/system-bootstrapper/platform
SEED_MOUNT=/media/bootstrapper-backup
SEED_DIR=/media/bootstrapper-backup/seed
SEED_UUID=REPLACE_WITH_BACKUP_FILESYSTEM_UUID
```

Mount the actual existing backup filesystem and create its `seed` directory
before an operation. The mount/UUID checks prevent a missing external disk from
being replaced by an accidental local directory. For local live storage, select an external backup filesystem distinct from the
system disk. Legacy volume-backed layouts may retain a disjoint Seed on their
selected retained volume. The target must be disjoint from live data; see the [storage guide](PERSISTENT_VOLUME.md). Normal startup,
configuration changes and TLS renewal do not require this medium. Deleting a VM
with local working data deletes that data, so preserve a completed external Seed
and its matching configuration before depending on a replacement host.

## Creating a completed recovery Seed

Install host integration with `system-bootstrapper host-bootstrap install-volume-host --checkout "$PWD"` so scheduled
Certbot renewals use `system-certbot`. For manual renewal and renewal dry-runs,
use the same wrapper, for example `system-certbot renew --dry-run`. It shares a
filesystem lease with Harvest. Do not run an unmanaged Certbot command or modify
certificate state manually during Harvest.

An explicit Harvest launches a transient helper from the exact controller image;
ordinary controller/GitLab containers keep no `/seed` binding. The helper checks
backup availability, host mount identity, permissions and free space before
quiescing any service. It obtains the global live-data lease at
`configuration/.storage-operation-lock` and the renewal lease, explicitly stops
GitLab's services with a bounded longer runit wait, independently verifies that
every enabled service is down, then stops the container. Inspection, service
quiescence and container shutdown share a 120-second budget. The final container
exit must be zero and Docker must not report an OOM kill.
A forced shutdown is rejected rather than described as a consistent database copy.
While GitLab is stopped, the authenticated Sync status/Fetch API remains available;
configuration and other control mutations are rejected. GitLab/registry writes are
unavailable for the duration of this cold backup.

Harvest copies `/srv`, `/ssl` and the mounted Certbot account/renewal state into a
new private staging directory. Disposable Unix sockets, FIFOs and device nodes
are excluded. Services recreate their process endpoints. The manifest records file
SHA-256 checksums, ownership, permissions, symlink targets and the exact GitLab
image reference and content ID. Newly generated manifests also record file
modification times and generation ownership. The staged payload is verified
before publishing `seed/current`, an atomic link to a completed
`seed/snapshots/<generation>`. Copy failure leaves the previous completed
snapshot selected.
After a settled Harvest, GitLab is resumed if it was running beforehand. If a
settled service stop fails while the container is still running, Harvest requests every
enabled service to run again; starting an already running container would not
resume those services. Resumption requires evidence that the copy and any remote
stop command have settled. An uncertain stop or transfer preserves the operation
leases and staging data for inspection.

The local rsync transfers and the Docker attachment have no elapsed-time
deadline. Rsync's protocol I/O timeout cannot establish the outcome of a local
filesystem scan, write or fsync. A quiet transfer can still be working.
Successful copy commands are followed by checksum and durable publication
checks. The launcher verifies the helper's full ID, name, image, ownership
label and exit state, then confirms its removal. Coordinated backup readiness
also requires the live and environment leases to have cleared.

SIGKILL, a lost host or power failure cannot execute cleanup. A remaining
`configuration/.storage-operation-lock`, backup `.operation-lock` or
`.system-bootstrapper-certificate-lock` is deliberate evidence
of an interrupted operation. If the Docker create or attach response is lost,
the launcher reports the generated helper name and the exact ID when witnessed.
List candidates with
`docker container ls --all --no-trunc --filter label=org.system-bootstrapper.storage-operation`
and use `docker container inspect FULL_ID` to compare the identity, image, label
and state. A helper still in the created state after an interrupted start can
begin later. Verify that the launcher, daemon-owned helper, any GitLab stop or
transfer, and any renewal have ended before resuming GitLab or clearing an owned
stale lease. Do not promote a `.harvest-*` staging directory to `current`.

If renewal cannot confirm that the Certbot process group has stopped, it
retains the certificate lease. A second renewal, backup or restore then finds
the lease occupied. Confirm that Certbot and its deploy hook have stopped and
identify the holder before clearing a stale lease. If cleanup fails after a
Certbot error, inspect both failures. A changed lease directory stays in place
for its current holder.

### Seed integrity and retention

Harvest verifies the previous managed generation before using it to share unchanged
file data through hard links. The native copy compares content and attributes,
preserving modification times, Unix ownership, permissions, ACLs and extended
attributes. Restore copies bytes into fresh live storage with separate inodes and
verifies the restored payload against the manifest. For a managed generation,
it also restores the exact directory modification times after removing the
certificate lock and the GitLab restore marker. It syncs and checks both
directories before reporting success. If finalization fails, preserve the
incomplete target and its leases for inspection. Treat completed generation
directories as read-only recovery inputs.

Allow space for a full first backup and for files that change in subsequent backups.
A failed transfer leaves prior data intact. Historical version-bound manifests
stay readable and are never enrolled in automatic retention.

Set `SEED_RETENTION=all` to retain every generation or use a positive number to
keep that many verified generations eligible for managed retention. `1` selects
the latest verified replacement. Harvest preserves incomplete, corrupt, foreign
and historical data. The separate retirement step for a coordinated backup also
requires a verified configuration ZIP and confirmed completion of its backup
helper. A previously completed managed pair can then expire if it falls outside
the retention count. Its configuration ZIP remains available separately.

Before starting Harvest, you can protect additional generations by writing their
names, one per line, to a private `keep-generations` file in `SEED_DIR`. Use names
from `SEED_DIR/snapshots` and set the file mode to `0600`. Upgrade and other
explicitly protected pairs are kept independently of the retention count.

### Run from the Wizard or the host

With the target available, **Harvest** in the authenticated Wizard uses the same
shared storage services as the installed `system-bootstrapper harvest` command.
You can instead select a reviewed host checkout and an available, accepted
complete controller image explicitly. Resolve and record its actual image
identity, then run the named command prepared by Quickstart or source installation:

```sh
sudo env PERSISTENCE_ENV_FILE=/etc/system-bootstrapper/persistence.env \
  system-bootstrapper harvest --checkout "$PWD" \
  --image sha256:REPLACE_WITH_ACCEPTED_CONTROLLER_IMAGE_ID \
  --check-only
sudo env PERSISTENCE_ENV_FILE=/etc/system-bootstrapper/persistence.env \
  system-bootstrapper harvest --checkout "$PWD" \
  --image sha256:REPLACE_WITH_ACCEPTED_CONTROLLER_IMAGE_ID
```

`--check-only` validates inputs without stopping services or copying payload.
A completed operation removes its owned helper. Only then detach the backup
medium. Save the corresponding **Wizard configuration backup** independently;
Harvest does not add that configuration to the Seed.

## Review and retire an obsolete upgrade checkpoint

Cold GitLab upgrade checkpoints and paired controller update checkpoints may be
needed for rollback after the services have recovered. Inspect the selected
installation before retiring one.

```sh
sudo system-bootstrapper storage checkpoints plan --checkout "$PWD" \
  --persistence-env /etc/system-bootstrapper/persistence.env
```

The plan protects every checkpoint referenced by a retained public upgrade plan
or GitLab prerequisite record. It also protects the newest verified recovery
checkpoint of each kind and retains incomplete, ambiguous and active state.
Keep additional dependencies by writing their IDs such as `gitlab:monthly-copy`
or `paired:previous-release` into `PERSISTENT_DIR/recovery/checkpoint-pins`, one
per line in a root-owned file with mode `0600`.

Select a single obsolete checkpoint and review the resulting `confirmSha256`.

```sh
sudo system-bootstrapper storage checkpoints plan --checkout "$PWD" \
  --checkpoint gitlab:old-operation
sudo system-bootstrapper storage checkpoints apply --checkout "$PWD" \
  --checkpoint gitlab:old-operation --confirm REVIEWED_PLAN_SHA256
```

Apply reacquires the live-state lease and revalidates ownership, integrity and
dependencies before retiring that exact directory. If retirement is interrupted,
inspect the retained live-state lease and the private `.retired-*` directory
before another storage operation.

## Restore an external Seed into a fresh local installation

Before native host installation, start/stop, persistence checks or recovery,
complete [host runtime preparation](../Prepare-Host.md#prepare-the-host-operations-runtime).
Fresh Quickstart prepares Node and operations automatically. Manual/source and
replacement-host paths must prepare or restore them first; `--install-host`
installs native host dependencies, not the missing operations runtime. Keep the
verified Node installation, `dist`, `node_modules` and `assets`
available offline before maintenance.

The inputs are the completed Seed, matching Wizard `bootstrapper.zip`, recorded
System source with its recorded Wizard layout, and declared image references or
verified image archives. The former live data directory is not an input.

1. Install Docker on the replacement Ubuntu host and check out the intended
   source revision with its recorded Wizard tree (initialize exact submodules only for historical gitlink releases). Select `PERSISTENCE_MODE=local` and
   a fresh local `PERSISTENT_DIR`, or explicitly select a mounted live volume.
   Mount the retained backup filesystem and set its `SEED_MOUNT`, `SEED_DIR`
   and expected UUID in the private host selector. Do not start GitLab yet.
   Prepare only the live directories and persistence marker from this selector:

   ```sh
   sudo env PERSISTENCE_ENV_FILE=/etc/system-bootstrapper/persistence.env \
     system-bootstrapper persistence --checkout "$PWD"
   ```

   This step neither starts containers nor requires the backup medium. It must
   precede `--check-only` on a fresh target: that preflight does not create paths.
2. Make the accepted complete controller image and exact harvested GitLab image
   available. Pull exact recorded immutable references or load separately retained,
   verified image archives. Rebuilding source is a new image attempt and is not
   a substitute for the recorded tested payload. A custom mutable tag is not a
   recoverable artifact. Preserve immutable private Wizard registry pins: their
   payload must be in the Seed rather than replaced by another build.
3. Select a compatible accepted recovery-tool controller as described above; it
   can differ from the preserved saved runtime controller. Keep the configuration ZIP in a private absolute path on the new host. Run
   the repository-owned host restore entry point with the accepted image:

   ```sh
   sudo env PERSISTENCE_ENV_FILE=/etc/system-bootstrapper/persistence.env \
     system-bootstrapper restore --checkout "$PWD" \
     --image sha256:REPLACE_WITH_ACCEPTED_CONTROLLER_IMAGE_ID \
     --configuration-backup /root/recovery/bootstrapper.zip \
     --check-only
   sudo env PERSISTENCE_ENV_FILE=/etc/system-bootstrapper/persistence.env \
     system-bootstrapper restore --checkout "$PWD" \
     --image sha256:REPLACE_WITH_ACCEPTED_CONTROLLER_IMAGE_ID \
     --configuration-backup /root/recovery/bootstrapper.zip
   ```

   Storage selection belongs to this host; old exported working paths must not
   override it. The helper validates the completed Seed and exact GitLab
   image/version/edition before service-data writes. Fresh empty scaffold
   directories and an explicitly imported configuration are allowed; existing
   live GitLab/TLS data is refused instead of overwritten. A corrupt or
   incomplete Seed does not become a valid restore source.
4. Restore copies only after validation. It durably creates
   `gitlab/data/.system-bootstrapper-restore-incomplete` before copying and
   durably removes it after verifying the restored payload. A failed copy keeps
   this guard; controller/GitLab startup refuses partly restored state. Inspect
   the failed operation and preserve its partial target and marker for diagnosis.
   After confirming its helper has ended, select another fresh live directory
   and restore the same verified Seed there. The native entry point refuses to
   resume over partial data; do not delete its marker or start writers manually.
5. Restore preserves the Seed's ownership and modes exactly. Older snapshots may
   contain an SSL root with mode `0700`, which prevents NGINX workers from serving
   HTTP-01 challenges. Before starting writers or certificate renewal, repeat the
   native preparation command from step 1. It prepares the public challenge
   directory and adds traversal permission to the SSL root while keeping private
   certificate directories and key files unchanged. The retained Seed is unchanged.
   Install Certbot as needed and run
   `sudo system-bootstrapper host-bootstrap install-volume-host --checkout "$PWD"`. This rebinds webroot renewal
   paths to the new live directory and installs the renewal/deploy integration.
   Set the required image selectors, then start with `sudo system-bootstrapper start --checkout "$PWD"`.
   Reprovision optional Review/Beta helpers explicitly if their old immutable
   image is absent; see the [environment procedure](../templates/project-bootstrap/wizard-environments/README.md).
   Runner managers/workspaces are recreated from configuration and restored
   GitLab state; old runner directories are not required inputs.
6. Verify authenticated Fetch, Wizard/GitLab/registry access, restored data and
   runner CI. After helper completion, unmount/detach the backup medium and
   verify configuration Push/restart and TLS renewal still work. They use only
   the new local live directory. Use `sudo system-certbot renew --dry-run`
   when configured DNS and certificate lineages are reachable.

Startup never applies a Seed automatically. Merely reattaching an old live-data
volume is a separate reuse path, not this backup-to-fresh-local restore.

If a controller restarts with a storage or upgrade lease and no incomplete-restore
marker, it pauses before starting writers and remains available to native recovery through
`docker exec`. It does not resume automatically when the lease disappears.
After completing the applicable recovery and confirming the live target is safe,
restart it deliberately with `sudo docker restart system_bootstrapper_1`.
An incomplete Seed restore still requires a different fresh target as above.

### Pulling a restored private Wizard image

After GitLab starts, the shared Wizard recovery service recovers an absent immutable
Wizard image from the platform's own registry. It validates the saved managed
Wizard receipt and registry/project identity, renders a GitLab/registry-only proxy,
and waits for GitLab's internal readiness endpoint. The verified local controller
credential requests a project deploy token through GitLab's documented API. The
token has only `read_registry`; Docker receives the password on standard input
and writes its login to a new private temporary directory. The helper pulls and
verifies the exact saved digest, revokes the token on success or failure, and
removes the temporary login. Old host Docker credentials are not recovery inputs.
Normal public-image startup and already cached exact pins need no token.

The deploy token has GitLab's next-day UTC expiry as a safety bound and is normally
revoked immediately. See the [GitLab deploy-token documentation](https://docs.gitlab.com/api/deploy_tokens/).
Only tokens with the reserved recovery purpose in the receipt's exact project are
eligible for cleanup. A failed revocation retains
`configuration/.wizard-image-recovery.pending`; startup must finish that cleanup
even if the image has since been cached. An interrupted process leaves
`configuration/.wizard-image-recovery.lock`. After verifying the old process has
ended, remove only that stale lock and retry startup; retain the pending file so
the helper can revoke the reserved credential. Credential failures stop startup
before Wizard and project services rather than substituting a different image.

If Harvest cannot confirm completion of the remote GitLab stop command, it keeps
its Seed and certificate barriers and does not resume services. Inspect the remote
worker and retained operation ownership before recovery; elapsed client timeout
alone does not prove that a delayed Docker command has finished.

## Verification boundaries

`tests/operations/storage-copy.test.cjs` exercises the native services and real rsync with a
fixture Docker command, including failed copies, forced shutdown, version mismatch,
corruption, missing completion markers, active writers, renewal locking and
interrupted-copy durability. Wizard model regressions cover literal assignments,
JSON/ENV/ZIP equivalence and the immutable signature.

The required [disposable platform scenario](../tests/e2e/README.md) additionally
runs real GitLab/runner/registry CI, exports configuration through the actual
Wizard model, removes the original private host and restores only declared
fresh-source images, configuration ZIP and completed external Seed into a
different empty local directory. It exercises missing backup storage and global
live-lease exclusion, refuses nonempty restore targets and corrupted payloads,
then detaches backup mounts before the real configuration Push/restart, runner
CI and TLS-renewal checks. It checks restored service/data identities, uncached private Wizard image
recovery and actual ACME account/renewal/deployment through a local authority.
These checks do not emulate a new VM's OS installation or systemd timer scheduling.

The retained-volume `recover-volume.js` path is separate: its image archives are
explicit inputs, whereas the configuration-plus-Seed scenario rebuilds declared
custom images from source. Neither path makes an older Seed a matching backup for
a newer configuration. Capture compatible inputs and verify the intended GitLab
image identity before recovery.
