# Cleanup and CI capacity

Use `system-bootstrapper cleanup` to inventory disposable CI resources for one GitLab project. Run it from a reviewed checkout on a host with the native CLI, Docker CLI and Buildx. Select the Docker daemon that hosts the runner's resources. Supply your GitLab server and numeric project ID when running outside CI.

```bash
export SYSTEM_CLEANUP_GITLAB_URL=https://gitlab.example.org
export SYSTEM_CLEANUP_PROJECT_ID=123
system-bootstrapper cleanup --scope containers,images,networks,volumes --dry-run
system-bootstrapper cleanup --scope build-cache,runner-cache --retention-hours 48 --json
system-bootstrapper cleanup --scope files,build-cache --retention-hours 48 --apply
```

Inventory is the default. The report gives the eligibility decision for each recognized resource. Apply mode first inventories the selected scopes. When a resource is eligible, it acquires a project lease on the selected Docker daemon and checks resource identity and dependencies immediately before removal. Container cleanup precedes a fresh inventory of attached resources. Dry run reports dependencies as they exist at inspection time.

Each job's scratch directory binds its GitLab authority, project, job and directory identity under the checkout's `.system-ci-scratch/` directory. Mounts and unrecognized owners are protected. A job can clean its own disposable resources during finalization. Abandoned resources require evidence that the owning job is terminal and the retention window has elapsed. The default window is 24 hours. Set `SYSTEM_CLEANUP_RETENTION_HOURS` or pass `--retention-hours` to change it. Failed-job diagnostics and release evidence have separate retention rules. See [GitLab operational artifact retention](../RELEASES.md#gitlab-operational-artifact-retention).

The estimated byte count includes resources with a known size. The report also counts missing estimates. After a removal attempt it records the observed change in free bytes on the workspace, Docker volume storage and Docker snapshot storage where available. CI takes the final Docker readings after removing the job's temporary directory. Each reported change requires a reading from the same filesystem both before and after cleanup. A shared filesystem can change while the job is running. The three readings can refer to the same device and must not be added together. If a removal outcome is uncertain, the report identifies the resource and the command exits unsuccessfully.

The daemon lease is a never-started, network-isolated container. Its name is unique to the GitLab authority and project. Competing clients wait for the current owner. Recovery checks the process start identity in the same kernel and PID namespace. Across namespaces it checks that the original GitLab executor container is gone and its job is terminal. Unverifiable ownership keeps the lease. Review the owner's job and daemon state before intervening.

Docker can create the lease after its client times out. Cleanup then watches for the original request's ownership marker. If cleanup exits with an unconfirmed result, inspect the job's final status and executor. Once the job has ended and its executor is gone, retrying the failed job runs the normal ownership checks and can recover the abandoned lease.

## Resource selection

| Scope | Checks before removal |
| --- | --- |
| `containers`, `images` | Known producer and generated name, authority and job labels, immutable identity, protected labels, image aliases, mounts and dependencies. |
| `networks`, `volumes` | Exact candidate identity and role, expected native driver and configuration, and no remaining endpoints, attachments or live-storage bindings. External Seed media and service volumes stay outside this scope. |
| `build-cache` | Exact job-owned BuildKit process and cache volume, accepted worker image, policy, contained mounts, verified inactive cache and no foreign attachments. |
| `runner-cache` | GitLab Runner volume labels, cache destination, project, original job and runner manager. The runner must be paused or an offline or stale manager generation must be explicitly identified. Its jobs and Docker attachments are rechecked. |
| `files` | Private job scratch marker and filesystem identity. The cleanup report, published artifacts, backups and recovery checkpoints live separately. |
| `artifacts`, `registry` | Independently verified Current and Next release identities, job and pipeline state, publication dependencies, retained recovery references and exact source-project artifact or tag ownership. |

For an explicitly retired runner cache, set `SYSTEM_CLEANUP_RETIRED_RUNNER_CACHES` to a comma-separated list of `runner-id:manager-system-id:exact-cache-volume-name` entries after checking the retired manager. Legacy or unidentifiable volumes remain visible as retained resources. To let the CLI verify job and runner state, configure appropriate GitLab read access as described in the [GitLab cleanup access guide](../RELEASES.md#gitlab-cleanup-access).

## Protected retention

Run the strict preview from the reviewed source project checkout.

```bash
system-bootstrapper cleanup --scope artifacts,registry --dry-run --require-complete-remote --json
```

This preview requires verified inventories for both scopes and a project
access token with the Maintainer role and `api` scope. It exits unsuccessfully
if either inventory or the retention dependencies cannot be verified. The
protected CI job runs this preview before apply and keeps separate reports.
Apply inventories both scopes again before deleting resources. See
[protected maintenance setup](../RELEASES.md#protected-maintenance-setup) for
private input configuration.

## CI lifecycle

The trusted job installs the project CLI and native tools first. It runs cleanup, checks capacity and prepares a private temporary directory before the expensive work. A successful script must complete its post-cleanup. GitLab's independent after-script finalizes failed or canceled jobs. If the runner disappears first, the next sweep uses the durable resource and job identities. GitLab's ability to look up earlier jobs depends on its job-token permissions.

The capacity report reads `MemAvailable` on the job host and on the Docker daemon host. It measures free space on the job workspace filesystem and uses a small network-isolated Docker probe to measure a reserved, empty project-owned local volume and the container snapshot filesystem. An unavailable required reading refuses the stage. The defaults below are GiB of available capacity. The memory threshold applies to both hosts.

| Profile | Memory | Workspace | Each Docker filesystem |
| --- | ---: | ---: | ---: |
| Documentation | 2 | 2 | 3 |
| Isolated components | 4 | 6 | 10 |
| CodeQL | 8 | 8 | 14 |
| Wizard browser | 6 | 8 | 14 |
| Candidate image | 6 | 8 | 18 |
| Platform | 14 | 40 | 40 |
| Runtime build | 4 | 4 | 8 |

Set `SYSTEM_CI_MIN_MEMORY_GIB`, `SYSTEM_CI_MIN_WORKSPACE_GIB` and `SYSTEM_CI_MIN_DOCKER_GIB` to select operator thresholds. The full platform also enforces its own candidate limits and reserve. Capacity measurements describe conditions at the time of the check. The component matrix, CodeQL, Wizard browser, candidate image, platform candidate and runtime image builds share the `system-disposable-candidate` GitLab resource group. GitLab queues these jobs before assigning a runner. This bounds cold image builds on a shared Docker filesystem while each job keeps its own capacity checks and cleanup evidence. Other projects sharing that daemon need their own runner capacity limits.

Trusted outer builds use a dedicated builder for each job. The platform job reuses its builder for its Controller and Wizard builds. The worker has a CPU, memory and PID ceiling. BuildKit garbage collection uses `SYSTEM_CI_BUILDKIT_MAX_GIB` (default 12), `SYSTEM_CI_BUILDKIT_FREE_GIB` (8) and `SYSTEM_CI_BUILDKIT_MAX_HOURS` (24). These thresholds guide garbage collection. In-use layers and the peak working set of a running build still require sufficient disk capacity.
