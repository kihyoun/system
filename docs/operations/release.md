# Release operations

`ReleaseService` owns accepted-candidate selection, recovery lineage, migration,
Runner and storage evidence checks, immutable controller/Wizard publication and
frozen release manifests. CLI and Nest providers can inject the same security
profile, lifecycle evidence policy and process port without running HTTP.
`system-bootstrapper release successor` and `system-bootstrapper release dockerhub` are thin CLI
entry points to the compiled module. `ReleaseService.publishDockerHub` promotes
the same frozen accepted pair, verifies public anonymous manifests and preserves
immutable tags without rebuilding either image.
Build the Bootstrapper package before using that entry point; it does not download
or compile dependencies during publication or recovery.

The lifecycle policy is required. Historical receipts use the historical guided
preview validator. A new product lifecycle must provide its own verified policy;
missing evidence is never accepted by default. Stage results retain their original
host and CI identities across cold recovery. Only allowlisted lineage fields are
copied into publication artifacts; registry credentials live outside artifacts
and are removed on success or failure.

`readSourceIdentity` interprets existing `system-successor-release-v1` metadata
without a `sourceLayout` as a separate Wizard commit (`wizardRevision`).
`system-monorepo-v1` identifies the tracked `wizard` tree.
`system-monorepo-v2` identifies the tracked `apps/wizard` tree.
Both monorepo layouts record the exact System commit and root tree, and record
the Wizard tree in `wizardSourceTree`. The verifier checks the path declared by
the discriminator even when two releases share the same Wizard tree bytes.
A symlink, duplicate Wizard roots, or fields from different layouts invalidate
the source identity. Both monorepo image revision labels identify the System
commit.

`readSuccessorRelease` binds source and image identities to the frozen evidence
bytes from one accepted pipeline attempt. Public GitHub assets keep the
`system-accepted-release-v1` wire format and carry the same discriminator
and `source.wizardSourceTree` for either monorepo. Historical assets retain
`source.wizardRevision` and `source.wizardRepository`. Public upgrade and
recovery provenance retain the original layout and source identity. Both
monorepo layouts keep the same native pipeline acceptance gates and the
same-attempt CLI package requirement.

### Evidence reuse between pipelines

An MR and a protected default-branch run may have the same source tree. The
merge commit can have a different revision, and even a fast-forward starts a
new pipeline. The candidate images embed the building job's identity. A new
build of identical sources can therefore produce different image digests.
Neither a tree match nor a commit match authorizes promotion of MR results
into a default-branch release.

Within one accepted attempt, publishers reuse the frozen candidate report,
the exact CLI archive and the two image digests. Publication retries recheck
the owning job, pipeline, revision, artifact checksums and image identities.
All release gates run on the protected pipeline. An operator can reproduce
the rejection of an earlier job or substituted report with
`node --test tests/gitlab/publish-github-release.js tests/operations/release.test.cjs`
after building the Bootstrapper package.

### Diagnosing a candidate failure

The platform job streams one JSON event at the start and end of each phase and
retains the same events in `test-results/successor/stages-<job-id>.jsonl`.
Read the first failed phase and any later cleanup failures. Each event identifies
the check and its elapsed time. A native failure adds the recognized operation,
exit status, signal and whether its outcome is uncertain. Phase-specific
evidence and JUnit reports remain under `test-results/e2e/`.

If `prepare-candidate-images` fails, read
`test-results/successor/image-preparation-<job-id>-failure.json`.
Its `operation` identifies the build, image transfer, probe or upgrade preparation
step that was running. Its `code` records the sanitized failure. For
`public-upgrade-source-archive-failed`, the preparer keeps any previously
completed archive until its replacement has been written and checksummed.

For a local ACME failure, read the candidate stage and its reason. The
candidate-image check loads the packaged adapter before platform acceptance.
An `acme-native-input-runtime-failed` reason points to the adapter input or
runtime setup. `acme-native-certbot-invocation-failed` identifies a client
invocation failure. `acme-native-certbot-refused` records a confirmed client
exit of 1. The restored-host negative test requires that refusal with the
deliberately blocked DNS target, then verifies successful renewal after DNS
is restored. The deploy-marker and publish/reload reasons identify failures
after Certbot returns. An unconfirmed outcome requires inspection of the owned
candidate and its cleanup receipt.

For a failed native firewall stage, the candidate's `results.json` identifies
whether owner validation, archive loading, image identity verification, the module
check, namespace verification or the host reboot failed. The read-only module check has a
30-second execution limit inside the verifier container. Scheduling that container
uses the candidate's overall deadline. A Docker client timeout leaves the remote
outcome uncertain. The candidate records the failure and cleans up its owned daemon.

The offline reboot verifier reports which boot failed and its last verified
milestone. A `timeout` reason means the guest exceeded its time to make further
progress. A `budget-exhausted` reason means the two boots used their combined
13 minutes. A `failed` reason covers a native failure or missing proof. A
`termination-unconfirmed` reason retains the private workspace while the
verifier lacks confirmation that its process has stopped.

For a public upgrade, inspect `system-bootstrapper upgrade --operation status`
with the saved plan directory. An interrupted or failed apply records
`lastActivePhase` and, when available, a structured native failure. The CLI
also prints native failure details to standard error. Diagnostics omit
command operands, credentials and raw child output.

From the repository root, run `npm --prefix apps/bootstrapper run build` and
`node --test tests/operations/release.test.cjs tests/operations/source-layout.test.cjs`.
The repository's existing `tests/gitlab/publish-successor.js` also tests the thin
entry point, recovery lineage, failed publication and private credential cleanup.
`tests/gitlab/publish-dockerhub.js` covers immutable tags, interrupted retries,
classic/containerd identities and anonymous digest verification.
These are local synthetic checks; they do not publish images or establish that a
real platform migration passed.

`ReleaseModule.registerNpm` exports the injectable `NpmPublicationService` for
standalone Nest callers. Its process, HTTP and GitLab evidence ports are explicit;
imports do not run commands. `system-bootstrapper release package-cli` and `system-bootstrapper release npm`
open and reliably close that context. The package entry point returns a Promise.
Preparation requires a clean tracked checkout at the native CI commit, matching
package/VERSION identity and positive safe pipeline/job identifiers. It packs the
already built runtime with lifecycle scripts disabled and records its exact
SHA-256/SHA-512 bytes. The native package job remains responsible for building and
testing that runtime before packaging; publication never rebuilds it.

Publication requires the existing protected default-branch acceptance gates plus
successful same-attempt package and GitHub release jobs. It compares all local
inputs against those jobs' artifacts before contacting npm. New monorepo GitHub
releases also require the package test; historical Gitlink releases retain their
existing gates. The npm registry is fixed to `https://registry.npmjs.org/`.
Publication uses a private temporary copy of the verified tarball and credential
file, excludes inherited npm configuration and unrelated secrets from the child
environment and disables package scripts. It cleans up the private directory
before waiting for registry propagation. If cleanup remains unconfirmed after a
publish attempt, one immediate registry read distinguishes a verified version,
a conflicting version and an unconfirmed outcome. The job reports the cleanup
failure even when the package is already public. Existing versions and
interrupted retries succeed only when the public
name, version and integrity match exactly; conflicting versions are never replaced.
`node tests/gitlab/npm-publication.js` exercises these paths with injected ports
and no network or live publication. The public CI entry points require the built
operations runtime and configured protected publisher credentials.


`ReleaseModule.registerGithub` exports `GithubPublicationService`. The service
uses typed acceptance, public-metadata, upgrade-provenance and immutable-release
presentation policies, with injected HTTP, process and accepted-image evidence
ports. The former GitHub and public-upgrade scripts are compatibility adapters.
Same-attempt native GitLab jobs and their exact artifact bytes must pass before
any GitHub tag or draft is created. Draft retries retain existing immutable
assets; published releases cannot acquire replacement assets. Anonymous readback
verifies the exact source, public image digests and every release asset. The HTTP
adapter bounds response streams and strips credentials before following an
allowlisted signed asset redirect. `tests/gitlab/publish-github-release.js` and
`tests/gitlab/public-upgrade-release.js` exercise both historical and monorepo
publication, interrupted drafts, privacy allowlists and native verifier roundtrips.

## GitLab operational artifact retention

The cleanup CLI can inventory and retire the source project's job artifacts and
the per-attempt tags in its internal `successor` and `successor-wizard`
registry repositories. Use the normal cleanup inventory and dry run to review
the GitLab scopes, `artifacts` and `registry`. GitLab can report these scopes as
disabled, read-only, or unknown while independent local cleanup still runs.
GitLab job logs, public release assets, public registries, and repositories
outside the selected project are outside this cleanup.

Current comes from the public publisher's latest stable release. Cleanup checks
the anonymous release listing and Git tag, the acceptance metadata checksum and
the public upgrade provenance. It also reads the version and upgrade graph from
the tracked cleanup checkout. The checkout, GitLab default-branch head, open
merge request heads, supported predecessor release tags, and retained recovery
dependencies remain protected. Missing or contradictory release evidence disables
remote deletion.

A job artifact is eligible only when the known job belongs to the selected
project and the job and its pipeline are terminal. The retention window starts
when the job finishes, including for failed or canceled diagnostics. Active
jobs, unknown job types, protected or live refs and unfinished publication attempts
remain protected. Release jobs that set `artifacts:name: system-operational-$CI_JOB_ID`
and `expire_in: never` leave the archive lifecycle to this policy. GitLab's native
expiration still applies to other artifacts. To retain a managed archive for
investigation or recovery, record its job ID in the dependency file. Manually
kept unmanaged archives are preserved.

A registry tag is eligible only when its name identifies an exact terminal
candidate attempt and that job's retained release manifest identifies the same
registry digest. An unresolved tag or missing provenance preserves the tag. The
candidate's archive stays until its internal aliases are gone so a partial
cleanup can resume with the same evidence. Reevaluate the archive scope on a
subsequent sweep after retiring registry tags. GitLab reports deleted tags
separately from storage reclamation. Registry blob reclamation follows the
instance's own garbage-collection configuration. Cleanup confirms the job
identity and the absence of non-log artifacts, or confirms that the exact
registry tag is absent in the same repository. A missing or inconclusive
confirmation leaves the deletion outcome unknown. If the DELETE response is
lost, cleanup uses the same readback and issues no second DELETE.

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

Ordinary jobs use the native GitLab job token for read-only evidence. GitLab's
fine-grained `READ_JOBS` project permission can make prior job states available
for orphan reconciliation. GitLab versions and project settings can restrict
that access. Missing access or job metadata leaves the outcome unknown. Use
protected maintenance for resources that ordinary jobs cannot verify.
