# Synchronize a physical backup to another host

A completed coordinated backup contains a configuration ZIP and a named, version-bound physical Seed. The installed CLI can copy that pair to a separate Linux host over SSH. Each published copy contains a complete Seed directory and ZIP. Rsync compares against the last verified destination generation, sends changed blocks and hard-links identical files on the destination filesystem.

## Prepare the receiver

Install the verified System Bootstrapper CLI with its supported Node runtime.
For a dedicated receiver, set `SYSTEM_RELEASE_TAG` to a reviewed release that
includes external backup synchronization, then run the release's
[Quickstart](QUICKSTART.md) from its reviewed checkout in runtime-only mode.

```sh
sudo bash infrastructure/quickstart/quickstart.sh --runtime-only "${SYSTEM_RELEASE_TAG:?}"
sudo /usr/local/bin/system-bootstrapper --version
```

The receiver uses this absolute launcher path and needs no running
System Bootstrapper services or local installation binding. Also install
OpenSSH server, rsync with ACL and extended-attribute support, and util-linux.
Use a POSIX filesystem with hard links, numeric ownership and durable
directory writes. Configure an independent disk by filesystem UUID. Mount it
and check its identity before creating a dedicated empty directory owned by
root with mode `0700`. Use root-owned directories for the mount, its ancestors
and the selector. Keep root access restricted to trusted backup operators.

Create `/etc/system-bootstrapper/backup-targets/offsite.json` owned by root with mode `0600`. Supply your actual mount path, directory, filesystem UUID from `findmnt --output TARGET,UUID --target /your/mount`, and a permanent catalog identity from `openssl rand -hex 16`. This example shows the fields.

```json
{
  "format": "system-backup-destination-v1",
  "mount": "/mnt/recovery",
  "directory": "/mnt/recovery/bootstrapper",
  "uuid": "your-filesystem-uuid",
  "identity": "replace-with-32-lowercase-hex-digits",
  "keep": 3,
  "protectedOperations": []
}
```

Use `"keep": "all"` or omit it to retain every generation. A positive integer keeps that many verified generations. Add full coordinated backup operation IDs to `protectedOperations` to retain them independently of that count, including generations required for a pending upgrade or recovery. Preserve the selector and catalog identity when reconnecting the same medium.

Configure a dedicated SSH key for the sending host. Pin the receiver's host key using an independently verified fingerprint. In the receiver account's authorized keys, restrict the key to its one selector. The key still authorizes writing and retiring backup data under that selector. Example key options for a root receiver with the standard CLI launcher are

```text
restrict,command="/usr/local/bin/system-bootstrapper backup-receiver serve offsite" ssh-ed25519 <public-key>
```

The `restrict` option disables forwarding and PTY allocation for this key.
The forced command accepts only the backup preparation, transfer and
verification requests for the named selector. If using root, ensure the
receiver's SSH service allows public-key authentication for that account
without enabling password login. Keep the usual host-level SSH controls.

On the sending host configure the root SSH alias `recovery-host` with the receiver's hostname, port, user, identity file and `IdentitiesOnly yes`. The CLI requires strict host key verification and batch authentication. Use a separate trusted administration channel for receiver configuration.

## Transfer and verify

From the installed CLI on the sending host, choose a completed operation whose Seed is available. Keep the selected Seed medium mounted throughout the transfer.

```sh
sudo system-bootstrapper backup status --json
sudo system-bootstrapper backup sync "$operation" --destination recovery-host:offsite --json
```

Set `operation` to the full ID from status. Success reports the named generation and SHA-256 digests of the Seed manifest and ZIP after remote verification. If the connection is lost, repeat the same command with the same ID. An already verified matching pair returns its receipt without retransmitting its payload. A damaged, conflicting or unconfirmed transfer cannot establish recovery or retirement authority.

Completed pairs live at `pairs/<operation>/` on the selected medium. That directory contains `pair.json`, `bootstrapper.zip` and `seed/current`, which selects its snapshot under `seed/snapshots/`. The catalog's top-level `current` selects the latest verified pair. For recovery, select the matching ZIP and physical Seed, the accepted release and matching version-bound GitLab image described in the [recovery contract](RECOVERY_CONTRACT.md).

Test the chosen copy on a separate host using the [isolated restore rehearsal](RESTORE_REHEARSAL.md).

The receiver stages transfers under `incoming/`. An interrupted reservation can hold its previous basis for recovery. Keep it until the receiver process has terminated, the mounted filesystem and catalog identity have been verified, and its exact reservation and any dependencies have been reconciled. An incomplete directory is never a completed backup. External synchronization does not repair damaged historical copies in place.
