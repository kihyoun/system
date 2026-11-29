# Coordinated Seed and configuration backup

Choose **Coordinated backup** in the authenticated Wizard and deliberately start
**Back up Seed and configuration**. The workflow validates the selected backup
filesystem, mount identity and available space through the native Harvest
entry point before stopping services. Missing or incorrect media is an error;
it never creates a replacement backup directory on the system disk. Normal
operation continues to use the independently selected live storage.

## Two recovery inputs

The completed Seed remains on the selected external medium under
`SEED_DIR/snapshots/<generation>`. Its `current` link selects the latest completed
snapshot. The Wizard offers the ordinary `bootstrapper.zip` configuration backup
as a separate authenticated download. It contains settings and secrets; store it
securely and independently of the server being backed up. A temporary server
copy is provided for download retry and is never the only copy to rely on.
The server retains completed download files under its private configuration
state directory until the operator deliberately removes those files. Do not
remove active operations or their leases to reclaim space.

The normal versioned recovery metadata in `bootstrapper.json` and `recovery.json`
records the exact Seed generation, manifest SHA-256, native completion time,
GitLab image identity, configuration capture time and SHA-256 of every captured
ENV file. Compare these with the retained Seed manifest and ZIP entries before
recovery. The ZIP download also has its own displayed SHA-256. No configuration
secrets or configuration payload are added to the Seed manifest.

When a managed Wizard has an explicit System Beta binding, the coordinated ZIP
also preserves the authorization for that exact candidate and its SHA-256.
During native recovery, select the trusted ZIP and its recorded Seed. Restore
checks the binding against the saved Wizard project and its Beta reservation
before installing it. A conflicting binding on the replacement host stops the
import. Older backups that lack this record remain usable. If the recovered
installation needs a new Beta binding, use the normal System Beta plan and
apply workflow. Opening or pushing a configuration in the Wizard cannot grant
this authorization.

If capture reports `invalid-system-beta-backup-binding`, inspect the saved
reservation and its candidate with the System Beta planning tools. An older
binding with extra fields needs a fresh plan using the documented candidate
fields. Review the candidate identity and apply the plan under the normal
Beta lifecycle rules before repeating the coordinated backup.

## Host CLI

Run these commands on the host with the registered CLI installation. The CLI start
and the Wizard submit the same authenticated operation.

```bash
sudo system-bootstrapper backup --wait
sudo system-bootstrapper backup status OPERATION_ID --json
sudo system-bootstrapper backup export OPERATION_ID --output /absolute/private/bootstrapper.zip
```

Omit `--wait` to submit and return the operation ID immediately. Leaving the CLI
observer or closing the Wizard leaves the native helper running. Use
`backup status` without an ID to show the latest operation. When a submission
cannot be confirmed, check the latest operation before trying to start another.

Export verifies the named generation on the selected mounted medium and writes
the ZIP and its pair descriptor to a private directory you prepare. The example
writes `bootstrapper.zip` and `bootstrapper.zip.json`. The files contain the ZIP
and the generation and checksums, respectively. An interrupted export can be
retried at the same location when an existing ZIP matches exactly. Choose a new
destination if an existing file differs. Keep the physical Seed independently.

Use `--json` for structured status, export results or progress records from
`backup --wait`, `restore` or `upgrade`. Follow the reported phase and elapsed
time. Native restore diagnostics go to standard error in JSON mode.

## Progress and failures

The global storage lease and configuration helper lease prevent concurrent
configuration changes during capture, Harvest and export. The certificate lease
also spans capture and Harvest. The ZIP reuses the normal Wizard model and ZIP
exporter and preserves the exact captured main and project ENV bytes. It never
exports unsaved browser edits. Native Harvest still performs its required cold
backup verification and resumes GitLab on completion or handled failure.
No pipeline or automatic restore rehearsal is started.

The Wizard shows the latest persisted operation, its phase and elapsed time
on reopening, including from another browser. After downloading, confirm that
you saved the ZIP securely. The native helper can verify both artifacts, but it
cannot confirm that your browser stored the ZIP. Keep both recovery inputs
independently.

A Harvest failure preserves the previous completed Seed. If a new Seed completed
but export failed, the result is partial and identifies that new generation;
there is no claim that an older ZIP matches it. Resolve the error and repeat the
workflow. A failed browser download can be retried against the retained ZIP.
If helper completion or service resumption is uncertain, inspect the native
operation and remaining leases before retrying. Never remove an active lease,
promote staging directories or describe an unconfirmed operation as complete.

Detach the backup medium after helper completion and GitLab resumption are
confirmed. Inspect the remaining leases first when settlement is uncertain.
A verified ZIP can still be downloaded after a later cleanup failure.

The default `SEED_RETENTION=all` retains completed generations. With
`SEED_RETENTION=1`, a later complete, settled backup can expire eligible older
Seed generations. Protected, partial and unverified generations are retained.
An expired pair still has a separate configuration ZIP, but its matching Seed
is no longer available on that medium. See [Seed integrity and retention](RECOVERY_CONTRACT.md#seed-integrity-and-retention).

## Compatibility and recovery

Restore verifies a paired ZIP against its named generation before importing or
writing live data. A newer generation selected by the current link does not
change that recorded association. Ordinary configuration Open, Backup, Push and Fetch and standalone Harvest and
restore keep their existing behavior. Old backups without pair metadata remain
usable with the existing manual matching procedure. Opening a paired JSON backup
retains historical metadata as unverified evidence and drops its asserted Seed
match; editing or re-exporting it does not make a fresh backup pair.

Follow the [recovery contract](RECOVERY_CONTRACT.md) with a matching completed
Seed, configuration ZIP, compatible recovery tools and freshly fetched source.
A matching checksum establishes association and integrity, not an automatic
restore authorization or proof that image payloads are independently available.
