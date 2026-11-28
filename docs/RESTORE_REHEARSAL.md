# Rehearse recovery from a selected backup

Run the installed CLI on a dedicated Linux verification host. Bring the configuration ZIP, its exported pair descriptor and the physical Seed from the same coordinated backup. Preload the exact GitLab image named in the Seed from the accepted release or an independently verified recovery archive. The native Docker daemon, rsync and the standard host CLI runtime must be available locally.

Mount the backup medium read-only where possible. On writable media the physical restore uses the ordinary Seed operation lock. Make a separate root-owned mode-0700 working directory on a filesystem with space for a full independent restore and at least 2 GiB of additional capacity. Provide memory for a GitLab container with a 6 GiB limit. The command accepts absolute, canonical paths. It requires no saved production installation selector, API token or public DNS.

```sh
sudo system-bootstrapper backup verify-restore \
  --configuration /mnt/recovery/pairs/OPERATION/bootstrapper.zip \
  --descriptor /mnt/recovery/pairs/OPERATION/pair.json \
  --seed /mnt/recovery/pairs/OPERATION/seed \
  --work-dir /mnt/rehearsal/work \
  --project example/application --commit "$expected_commit" --json
```

Replace the paths and operation ID with your own selection. For a local CLI export, pass the ZIP and its adjacent `.json` descriptor plus the physical Seed root. Supply an independently recorded Git commit and project path to verify repository content. Omit both options to check the restored GitLab database, application settings and readiness without selecting a particular repository.

The CLI verifies the ZIP and named manifest, restores the configuration into private files, checks the Cube signatures and uses the normal physical restore to verify the copied payload. It starts the exact GitLab image against fresh copies of its three service directories. The clone uses Docker's `none` network, private namespaces, bounded CPU and memory, no published ports and no Docker socket. The original ZIP, Seed and installation data are outside its mounts. The CLI waits for GitLab's local readiness endpoint and queries the restored database and requested repository. The result includes the verified operation, digests, image identity, aggregate counts and commit-check result.

The CLI writes progress and the failure reason to standard error, including with `--json`. For example, `restore-rehearsal-failed-at-restore-files` identifies the file restoration phase. A mismatched configuration ZIP reports `configuration-backup-checksum-mismatch` during pair verification.

A successful run removes its verified clone and working subdirectory. A failure after workspace creation retains the private `system-restore-check-*` subdirectory under the selected `--work-dir`. The CLI prints `restore-rehearsal-workspace` and the assigned directory name to standard error. The directory’s `owner` file records the same name. If the CLI reports `restore-rehearsal-cleanup-unconfirmed`, check that name and the container's ownership label before removing any test resources. Protect the restored copy as you would the backup itself. A readiness or data failure leaves the backup available for another rehearsal.
