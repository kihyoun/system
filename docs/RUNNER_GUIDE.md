# Runner persistence

The prepared native `dist/modules/lifecycle/entry.js runner-start CHECKOUT`
entry invokes the shared `RunnerLifecycleService`, which
reads the platform's `PERSISTENT_DIR` and generates a Compose service
for each runner manager. Manager `runner_docker_1` binds:

- `PERSISTENT_DIR/runners/runner/1/config` to `/etc/gitlab-runner`;
- `PERSISTENT_DIR/runners/runner/1/home` to `/home/gitlab-runner`.

Project pools use `runners/<project>_runner/<index>/` instead. Each manager keeps
its own `config.toml`, runner system ID and home. The runner image's declared
volumes therefore do not create anonymous storage. Do not scale the template
service directly: its bind mounts cannot distinguish individual managers.

Each pool uses one GitLab runner record and authentication token. Its managers
have distinct system IDs; GitLab lists them under the runner's **Runner managers**
section rather than as separate runner records. Saved per-manager configuration
keeps those identities stable across restarts.

Counts from zero through 50 are supported. Shrinking removes the excess
containers while retaining their directories; growing reuses those directories.
The `runner-stop` action also retains registration and data. Run `runner-unregister` explicitly only
when intentionally removing registration. The generated Compose file is
temporary; its paths are deterministic and reconstructed on each invocation.

When invoking these entries inside the bootstrapper, mount the host's
`PERSISTENT_DIR` at the same absolute path inside the container. Runner directories
are prepared there before the host Docker daemon mounts them. The platform must
check that the persistent volume is mounted before startup. A migration from
anonymous volumes must copy each existing manager's config and home into its
corresponding directory before replacing its container.

`provision.js` writes the main configuration under `SYSTEM_CONFIG_DIR` when set
(the controller uses `/state`). This preserves the legacy configuration symlink
when atomically recording a newly provisioned runner token.

Registration passes the token through Docker's named environment option; the token
is never part of process argv. Endpoint migration copies a private mode-600 file
and atomically renames it inside the managed runner. Failed copies preserve the
previous configuration. An interrupted remote copy/rename retains its uniquely
named temporary file and the startup recovery barrier until ownership is settled.

Run the lifecycle regression in the built controller image too, since its
BusyBox utilities differ from the Debian component-test image. Set
`BOOTSTRAPPER_IMAGE` to the exact controller image you built:

```sh
docker run --rm --network none --read-only --tmpfs /tmp:exec \
  -v "$PWD:/work:ro" -w /work --entrypoint node \
  "$BOOTSTRAPPER_IMAGE" tests/gitlab-runner/persistence.js
```

This uses the runtime's actual temporary filesystem, without Docker access or live state.
Build the Bootstrapper package before running the compatibility commands. Runner
setup shares the persistent controller lease; an inherited upgrade must supply
its exact operation identity and remain the live ancestor of the runner command.

Native provisioning uses the shared GitLab controller credential and REST API.
It preserves an existing instance runner only after verifying its policy and an
exactly owned manager configuration/token, or a private saved credential receipt.
The receipt is under `/srv/gitlab/config/system-bootstrapper-auth/runner.json`,
inside the GitLab configuration volume included by Harvest/Seed. It must stay
private; do not copy it into a configuration ZIP. Existing configured runner
tokens remain supported. Normal startup never resets an unavailable token.

If the old token cannot be recovered, explicitly rotate the exact runner ID in
the prepared controller mount namespace:

```sh
node apps/bootstrapper/dist/modules/lifecycle/entry.js runner-rotate "$PWD" RUNNER_ID ROTATION_OPERATION
```

Replace `RUNNER_ID` with the existing instance runner's numeric ID and
`ROTATION_OPERATION` with a new 48-character lowercase hexadecimal operation ID.
Retain that ID until recovery finishes and use the **same** value for every retry.
The controller must have its normal `PERSISTENT_DIR`, GitLab configuration and
`SYSTEM_CONFIG_DIR` mounts. This command shares the persistent startup barrier
and runner-registration lock. It stops exactly owned existing main-pool manager
containers, resets the token once, updates the private receipt, manager tokens and
main configuration, and leaves managers stopped. Schedule this operation when
jobs may be interrupted. It preserves the runner record, configuration fields and
manager system IDs; it does not unregister managers. Restart through
`node apps/bootstrapper/dist/modules/lifecycle/entry.js runner-start "$PWD" main` after success.

An interrupted request retains its exact Docker exec ID and private response
files. For a normally returned failure without a retained startup barrier, repeat the
same operation. If the startup barrier was retained after interruption, use:

```sh
node apps/bootstrapper/dist/modules/lifecycle/entry.js runner-reconcile "$PWD" STARTUP_OPERATION ROTATION_OPERATION
```

`STARTUP_OPERATION` is `startup-` followed by the operation from the private
`SYSTEM_CONFIG_DIR/.storage-operation-lock/startup-owner.json` receipt. This file
contains ownership metadata, not credentials. For interrupted initial runner
provisioning, use the literal `provision` as the final argument instead of a
rotation operation. Reconciliation verifies the matching runner journal and exact
Docker exec, and requires the previous owner to be dead using boot, PID start and
PID namespace identity. It reuses the existing barrier; it never deletes a foreign
storage/upgrade lock. Old receipts without process proof and same-boot namespace
changes remain refused. It recovers the saved response rather than issuing
another reset. A different operation is refused while one is pending. If curl
finishes without a complete response, or the recorded exec disappears before its
result is recovered, the command fails closed and retains the receipt. Restore a
matching Harvest/Seed snapshot before retrying; deleting the pending journal or
blindly issuing another reset is not recovery. Conflicting or unreadable manager
configuration is also refused rather than adopted or overwritten.

## Wizard Beta project runner

Create a runner in the System project's **Settings → CI/CD → Runners**. Assign
only the `wizard-beta-client` tag, turn off untagged jobs, lock it to the project,
and leave **Protected** off so it can accept jobs from unprotected MR branches.
Keep its runner authentication token private. Pause this runner while setting
it up. Start the isolated manager from an administrative Bash shell on the
existing x86-64 System host with its selected live storage mounted. Substitute
the three HTTPS hostnames for your installation. The image pins below are the
manager and helper pair in the current GitLab security release and the Node
image selected by the Beta CI job.

```bash
GITLAB_HOST=gitlab.example.com
GITLAB_REGISTRY_HOST=registry.example.com
SYNC_HOST=sync.example.com
POOL=wizard-beta-client
MANAGER="${POOL}_docker_1"
RUNNER_IMAGE='gitlab/gitlab-runner:v19.6.0@sha256:fb454a097fd26ea329b0234d6d82b53ae25f672bd625c278eaaee683a00f2507'
HELPER_IMAGE='registry.gitlab.com/gitlab-org/gitlab-runner/gitlab-runner-helper:x86_64-v19.6.0@sha256:41cd8d2b71d8bd25bb4e3ecd05d866da987cd2c969107a18b48538d697e6356a'
JOB_IMAGE='node:24.22.0-alpine3.24@sha256:44fce696f38ba8c987c4db89954051000bbd05ffd8d8659ba15ed4a8602e937f'

docker exec \
  --env GITLAB_RUNNER_SCALE=1 \
  --env "GITLAB_HOST=$GITLAB_HOST" \
  --env "GITLAB_REGISTRY_HOST=$GITLAB_REGISTRY_HOST" \
  --env "GITLAB_RUNNER_IMAGE=$RUNNER_IMAGE" \
  system_bootstrapper_1 system-bootstrapper lifecycle runner-pool /system up "$POOL"
```

This starts only the named pool. Its manager configuration and system ID are
saved under `PERSISTENT_DIR/runners/wizard-beta-client/1/config`. On a fresh
manager, register once using its project token. The registration flags affect
only the manager's Docker executor. The executor receives no host bind mounts,
Docker socket, or services. Docker supplies a temporary workspace volume shared
with the helper, which clones the repository and uploads the dotenv artifact.

```bash
(
  set +x
  read -rsp 'Project runner token: ' CI_SERVER_TOKEN
  printf '\n'
  export CI_SERVER_TOKEN
  docker exec --env CI_SERVER_TOKEN "$MANAGER" gitlab-runner register \
    --non-interactive --description "$POOL" --limit 1 \
    --url "https://$GITLAB_HOST/" --clone-url "https://$GITLAB_HOST/" \
    --executor docker --docker-image "$JOB_IMAGE" \
    --docker-helper-image "$HELPER_IMAGE" --docker-allowed-images "$JOB_IMAGE" \
    --docker-privileged=false --docker-disable-cache=true --docker-services-limit=0 \
    --docker-memory=512m --docker-cpus=1 \
    --docker-extra-hosts "$GITLAB_HOST:host-gateway" \
    --docker-extra-hosts "$SYNC_HOST:host-gateway"
)
docker exec "$MANAGER" gitlab-runner verify
```

The manager connects to the configured GitLab hostname over HTTPS. The helper
needs the same hostname and trusted certificate for checkout and artifacts.
The job uses `SYSTEM_BETA_SYNC_URL` to reach Sync. The two job DNS overrides
resolve the platform hostnames to the local Docker host gateway, preserving
the configured TLS names. Use these overrides when the entry proxy is reachable
at the gateway on port 443. If your installation uses a different reachable
address, use your working DNS or explicit mappings for the same HTTPS names.

Resume the runner and confirm that GitLab lists its manager online. Start a
tested MR's manual Beta job. Check that the job picked this project runner,
checked out the MR commit, and uploaded the dotenv artifact. During execution,
substitute its numeric job ID and inspect the runner-created containers:

```bash
JOB_ID=123
docker ps -aq --filter "label=com.gitlab.gitlab-runner.job.id=$JOB_ID" |
  xargs -r docker inspect --format '{{.Name}} privileged={{.HostConfig.Privileged}}{{range .Mounts}} {{.Type}}:{{.Destination}}{{end}}'
```

Check that the job and helper report `privileged=false` and that no mount is
of type `bind`. Verify that the GitLab environment link opens the Beta URL.

The same live storage preserves the manager on restart. After a restore to
fresh live storage, use the same pool start and registration procedure with
the restored project runner's private token, or reset the token of that exact
runner ID if its prior manager is no longer in use. Keep the token with your
private recovery inputs. Runner workspaces are disposable. Before planned
GitLab maintenance, pause this runner in GitLab and wait for its active job
to finish. Resume it after GitLab and Sync are ready and verify it again.
