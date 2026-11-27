# Native process ownership and recovery

A CLI command, a Sync request and a CI job can all launch native work. The owner of an operation starts it once, supplies its cancellation signal and awaits settlement. A UI or CLI following an operation can disconnect at any time. A process waiting on a lock, a quiet transfer and an unavailable endpoint can all look idle to an observer. Only the lock owner, transfer program or protocol probe can provide evidence that distinguishes those states.

## Execution boundary

Use the shared asynchronous managed process adapter for a native process with an ongoing lifecycle. Start one process per operation. Expose its lifecycle as a shared RxJS Observable and its single final result as a Promise. The owner starts execution independently of event subscription. Late subscribers can observe current lifecycle state. Do not replay captured child output into later sessions. Keep child arguments, credentials, private streams and paths out of public events. A trusted caller can consume bounded output directly for a specific purpose.

A spawn, a stdout or stderr byte count, a requested stop and a verified exit are distinct events. A byte count measures transport activity. Use verified domain milestones such as a completed Seed manifest, checked copy inventory, database migration state, job ID with terminal status, or readiness response to report operational progress. An unchanged status can represent productive work or waiting. Report unknown progress when the underlying service cannot distinguish them.

The owner can request cancellation explicitly. Unsubscribing from the event stream releases only the observer. A timeout records why the owner requested termination. The asynchronous adapter signals its owned process group, escalates if needed and verifies that live group members have drained. A nested child of a verified upgrade supervisor stays in the existing journaled group. The outer supervisor owns termination and reconciliation of that group. A nonzero exit, cancellation, deadline, output limit and failure to confirm cleanup require distinct handling. Preserve the original operation failure when reporting additional cleanup failures.

An OS process group covers local descendants that remain in that group. A Docker daemon, a GitLab pipeline and a persistent helper can outlive their local client. Use exact resource identity and terminal readback to establish the operation outcome. Maintain live-state and recovery barriers while ownership or outcome remains unresolved. A disconnected client, lost process, timeout or stale heartbeat never authorizes a destructive retry.

## Deadline ownership

| Owner and purpose | Observable protection and cancellation | Recovery and CI interaction |
| --- | --- | --- |
| Individual DNS, TCP, TLS, HTTP, Docker inspection and GitLab API probes | Limit one transport or lookup. Destroy its request/socket or terminate its local query. Probe failure describes this attempt. For readiness, pass at most the remaining observation budget to the probe. | Poll again only for safe reads. Reconcile an ambiguous remote write by identity. An outer job or operator observation budget can end first. |
| Service startup and readiness | Use the expected listener, certificate, container state, migration counts and authenticated service response. Operator-selected readiness windows bound waiting for the next usable state. | Retain the last unmet gate and exact owner. Re-enter through status or recovery. A healthy long-lived Sync server has no scheduled expiry. |
| File transfer, snapshot and cold checkpoint | Distinguish source inventory, transfer, checksum, durable manifest and release of writer barriers. Long transfers can be quiet or storage-limited. An explicit maintenance deadline must cover the whole operation it owns. | A local Docker attach deadline cannot establish that the copy stopped. Inspect the specific helper and its stored result before cleanup. Preserve incomplete restore markers, the last verified Seed and cold checkpoint. |
| Shutdown, native stop, lock acquisition and command grace | Protect a defined quiescence window, signal escalation or nonblocking lock attempt. A child close event describes the leader and its streams. Verify the live process group or remote service state before proceeding. | Retain uncertain outcomes and receipts. Verify boot/process identity during recovery. Do not break a lease by age. Keep enough time for confirmation and independent cleanup. |
| Foreground services, subscriptions and background jobs | Cancel explicitly on owner shutdown. Polling cadence, UI debounce and heartbeat are observation mechanisms. They cannot detect a deadlock on their own. | Recover using durable operation IDs and status, never by replaying a request just because polling stopped. Authentication expiry limits credentials separately. |
| Bounded utility commands and diagnostics | Bound output and individual probes, downloads and metadata tools. A synchronous command occupies the Node event loop. Use it only when its caller and operation can tolerate that wait. | Diagnostic failure must preserve the triggering failure. Read-only probes can have different retry rules from mutation commands. Offline recovery requires prepared tools. |
| Test harness, GitLab job, script and after-script | The runner or disposable harness imposes an independent wall-clock ceiling. The committed CI configuration sets distinct execution and cleanup budgets per job. A runner crash can skip both signal handling and after-script. | Run cleanup with independent cancellation and ownership evidence. Reconcile abandoned resources from receipts on the next run. A job timeout establishes a job outcome, not a remote resource outcome. Preserve diagnostic artifacts and release gates. |

## Wizard project operations

The project worker sends each request to the native GitLab CLI through stdin. At most two GitLab helpers run concurrently, with up to 50 requests waiting. The four-minute GitLab helper budget and three-minute routing budget bound the local command. A timeout asks the shared supervisor to terminate and verify the local process group. The worker holds its slot through settlement. If group termination remains unconfirmed, Sync blocks new native GitLab and routing commands. Stored receipts and in-process job status remain readable. Each new admission rechecks the original group identity. If the kernel can no longer establish identity, inspect the process tree and the stored operation at the host before recovering the service.

A launched GitLab write can succeed remotely even when its CLI returns an error or an incomplete response. Check the recorded project, pipeline or environment operation before any retry. A refusal before spawn has no remote side effect. Disconnecting a Wizard request leaves the existing job running. The job result can be observed again using its original operation identity.

## Storage and upgrade settlement

Harvest and restore use local filesystem paths in an owned storage helper. Local rsync can spend time scanning directories or waiting for a filesystem flush without writing to stdout. The copy and its Docker attachment have no elapsed deadline. An operator can inspect the exact labelled helper while it runs. A disconnected client cannot establish its exit status. Completion requires a matching immutable container ID, terminal Docker state, released ownership, removal of the exact helper and, for coordinated backup, the native completion stamp. See the [recovery contract](../RECOVERY_CONTRACT.md) for inspection after interruption.

Cold Controller checkpoints record the helper name before creation and the full ID before start. Each Docker control observation has a 30-second limit. The copy remains active while the exact helper runs. A clean exit, verified mounts and matching source and destination inventories establish completion. GitLab database readiness uses a separate monotonic window across its nested probes. The upgrade guardian owns local checkpoint I/O and its process group independently of that window.

Linux managed children give their group five seconds after a termination request before escalation. Group and pipe confirmation have separate bounded waits. If the kernel cannot confirm identity or termination, the result carries an uncertain outcome. The caller's durable recovery policy decides whether its lease can be released. Windows resource sampling uses its platform-specific tree termination adapter.

## Verifying the boundary

From the repository root, build the locked backend and run the focused fixtures. The fixtures create synthetic files and child process groups.

```sh
npm --prefix apps/bootstrapper ci
npm --prefix apps/bootstrapper run build
node --test --test-concurrency=2 tests/operations/managed-child.test.cjs tests/operations/process-input.test.cjs tests/wizard/rails-completion.js tests/bootstrapper/lifecycle.js tests/gitlab/upgrade-child.js tests/gitlab/upgrade-recovery.js
```

The storage and upgrade fixtures also run under the isolated component harness. Use a temporary process group with a deliberately slow child, a child ignoring termination, concurrent subscribers, an explicitly cancelled operation and a disconnected observer. Verify live descendant disappearance before freeing ownership. Inject a secondary cleanup failure and assert that the original failure remains available. Domain tests must separately witness the exact helper, checksum, restart state and receipt. RxJS virtual time is appropriate for deterministic sequences produced by a scheduler. These process tests use real operating-system pipes, signals, deadlines and kernel group membership. Virtual time cannot establish that a Linux descendant has exited. Test concurrent and late subscribers against the same process and check listener counts at settlement. Real Docker and GitLab transitions use the isolated candidate acceptance described in the [test guide](../../tests/README.md).
