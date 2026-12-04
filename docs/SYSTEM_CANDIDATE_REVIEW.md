# Optional Wizard Beta from the System candidate

System and Wizard share one repository. The optional Wizard Beta uses a fixed
HTTPS address and the exact Wizard image of an accepted System candidate. It
starts no extra build or complete platform pipeline. Production promotion is a
separate, deliberate operation. Ordinary application projects retain Review,
Beta and Production; an isolated platform test is a disposable verification
installation, not a permanent Beta platform.

## Configure Beta

Use the existing private System project with the root CI configuration, a
protected default branch, and the required pipeline and discussion gates.
Configure a permitted Docker runner for the System candidate tests.

In the Wizard choose **Configure System Beta**. Select the existing System source
project and its namespace. The source project and the registered Wizard can
belong to different GitLab namespaces. Set the exact HTTPS Beta hostname and the
certificate and key paths under `/ssl`. Preflight checks the source tree, DNS and
certificate. Confirm to reserve the chosen project and route.

For merge request jobs, run a reviewed controller version that supports MR Beta.
In the System project's CI/CD variables set `SYSTEM_BETA_SYNC_URL` to that
controller's HTTPS Sync origin, such as `https://sync.example.com`. This public
address must be available to MR jobs. Assign a project runner with the
`wizard-beta-client` tag, the Docker executor in unprivileged mode, and no host
mounts or Docker socket. Allow it to reach the Sync HTTPS endpoint. The job
authenticates with the short-lived GitLab job token. The controller checks the
job and its maintainer permissions through GitLab.

## Accept a merge request on Beta

1. Open a same-project MR targeting the default branch. Wait for the required
   jobs on the pipeline for its current source commit.
2. As a project Maintainer or Owner, start `deploy:wizard-beta` in that MR
   pipeline. The controller automatically selects the MR's verified candidate
   and deploys its immutable Wizard image.
3. Open GitLab's environment link. The job log reports the MR and commit that
   the job deployed. Review the change while the MR is still open.
4. To test a different MR or a revised commit, start Deploy in the corresponding
   current MR pipeline after its required checks succeed. The shared Beta switches
   to the latest successful manual deployment and removes the preceding candidate.
   A failed update keeps the preceding candidate serving Beta.
5. Use `stop:wizard-beta` from the pipeline serving Beta when acceptance finishes.
   A superseded pipeline cannot stop a later deployment.

GitLab records each MR under `wizard-beta/<project-id>/mr-<iid>`. This keeps
GitLab's deployment ordering independent across MRs. Every entry links to the
same Beta host, which serves the currently deployed candidate. To take that
candidate offline after closing its MR, run its pipeline's Stop job explicitly.

The MR jobs require a pipeline for the MR's source head (`detached` in GitLab).
They reuse the existing build and leave public release and live Production
promotion to their own workflows. The controller verifies the current MR head
and the required candidate jobs before deployment. The pipeline serving Beta
can stop its deployment even if its MR advances or closes.

## Deploy a protected default-branch candidate

After the System candidate has passed all required checks, use the repository
operator tool with a private JSON input file. The input supplies operation,
projectId, projectPath, namespaceId, defaultBranch, pipelineId, candidateJobId,
sourceCommit, wizardSourceTree, helperImage, wizardImageId and wizardImageRef.
Use exact values from the accepted candidate release metadata and the configured
reservation. The source commit identifies the shared repository; the Wizard tree
identifies its committed subdirectory. Retain the helper image for Stop.

Read the reservation operation from the authenticated Sync status endpoint
/projects/wizard/preview-setup. In the accepted candidate's release.json, map
sourceRevision to sourceCommit, imageId to helperImage and wizardRegistryReference
to wizardImageRef; copy projectId, pipelineId, candidateJobId, wizardSourceTree and
wizardImageId exactly. Supply projectPath, namespaceId and defaultBranch from the
same selected shared GitLab project. The helper image must already be present on
the controller's Docker host with the exact accepted source/job labels; retain it
for Stop. No value from an unrelated pipeline can authorize this reservation.

```sh
system-bootstrapper system-beta bind plan /state/beta-input.json
system-bootstrapper system-beta bind apply /state/beta-input.json PLAN_HASH
```

Run the binding tool from the reviewed checkout on the Docker host that runs the
canonical controller, with Node 24 and access to its Docker socket. The private
input is a candidate selection, not a credential file. Inspect the plan before
applying its exact hash. Then open that accepted protected default-branch push
pipeline and manually run deploy:wizard-beta or stop:wizard-beta. These optional
jobs are present without enabling a project variable; setup and binding do not
start another pipeline. The launcher reads the explicit persistent v2 binding,
checks the current job's project, pipeline and source commit against it, and reads
the exact HTTPS host from the bound reservation. A missing, stale or foreign
binding fails closed; clicking Deploy never creates one. Old SYSTEM_BETA_OPERATION
and WIZARD_BETA_HOST variables, if retained, must match or be removed deliberately.
No manually provisioned API token is needed for this launch path. After successful
execution and owned helper cleanup, test-results/system-beta/environment.env
provides SYSTEM_BETA_URL for GitLab's environment link. Deploy and Stop reuse
the existing release artifact and immutable images; verification checks project,
job, candidate pipeline, shared source tree, image identities, storage/upgrade
acceptance and browser cleanup before routing. No arbitrary image endpoint is
provided. Stop remains available when build artifacts expire.

## Existing installations and recovery

Old configuration JSON/ZIP files remain readable and inert. Opening or fetching
a backup never creates projects or deployments. Old desired preview settings
remain version 1 until the user explicitly selects Configure System Beta. Review
values are not repurposed as Beta hosts. Existing repository identities, managed
source receipts, user edits and import history remain retained.

New System Review deployment and binding are retired. Stop an old active Review
with its retained original job/binding using the historical launcher in stop
mode, then use the owned stopped-route cleanup. Inspect pending and retired
resources before migration. Cleanup validates exact operation, project,
generation and labels; it cannot remove Production or another project's resources.
Do not delete bindings, receipts, generation floors or tombstones to bypass a
conflict. Beta setup refuses active, pending, retired or uncleared stopped routes.

```sh
system-bootstrapper system-review stop
system-bootstrapper project-environments-cleanup OPERATION
```

The Stop launcher requires the original job identity and retained helper image.
Run it from the original authorized job; do not fabricate CI evidence. If its job
cannot run, recover with the retained historical release tools and owned receipt.
Bindings and histories belong to persistent controller state and must accompany
the matching Harvest/Seed recovery. Configuration backup remains separate from
service-data backup. Historical releases without a source layout field keep their
separate Wizard gitlink identity; never reinterpret that commit as a shared tree.

## Verification and capacity

Component and candidate gates remain required. Beta binding, launcher and verifier
fixtures cover foreign ownership, stale jobs, image/source mismatches, credential
cleanup and expiring-artifact Stop. Compare durations and resource use from
comparable accepted candidate runs. Removing optional Review jobs does not by
itself shorten the isolated full platform test; no measured saving is implied.

The disposable platform scenario declares `native-lifecycle-with-contract-verifier`.
Shared setup, binding, Docker Beta deploy/stop, exact-host TLS, Production
preservation and owned cleanup run natively. Its authorization verifier uses
`contract-fixture` evidence: the parent candidate is still running, so it cannot
authorize itself as a completed pipeline. Positive and negative contracts exercise
the production verifier separately. Production launchers have no fixture switch.
Offline tests or check-only preflight do not establish a completed native run.
