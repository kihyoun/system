# Initialize the Wizard repository from pinned source

System now includes regular Wizard sources under `apps/wizard/`. A fresh checkout
needs no submodule download. Wizard and Sync keep separate dependencies, tests
and Docker images. Change both components in one System commit and merge request.
The import commit retains the original Wizard repository as a merge parent;
original commits, authors and historical gitlinks remain reachable. Keep the
historical source repository and published tags available for older releases.

New source snapshots use version 2 and `sourceLayout=system-monorepo-v2`, with
`sourceRevision` identifying the System commit and `wizardSourceTree` identifying
its Wizard tree. Historical version 1 snapshots preserve their original separate
Wizard commit and exact manifest hashing. Packaging reads committed Git objects,
never dirty or untracked files. Source-only legacy imports remain explicit;
new optional Beta uses the shared System candidate instead of a separate build.

The verifier also accepts `system-monorepo-v1` for releases with the regular Wizard tree at `wizard/`. The v2 layout binds the tree at `apps/wizard/`.

This is the legacy managed-source workflow. An explicitly adopted
[source-primary repository](../templates/project-bootstrap/wizard-source-primary/README.md)
develops directly through its own merge requests and does not import source.
Generic `.system-bootstrapper/build-v1/` producers committed by such a repository
are excluded from legacy source snapshots: managed build activation installs its
own reviewed recipe in that reserved namespace.

The registered Wizard project represents the existing interface. Source
initialization is a separate, explicit operation; automatic registration,
startup, Fetch and configuration Push never import application source.

## Use the action

1. Run matching System and Wizard versions, complete default Wizard registration,
   connect to Sync and Fetch the project list.
2. Expand the managed Wizard project and choose **Initialize Wizard source**.
3. Check the repository, source revision and file count in the preview.
4. Select **Import source**. The authenticated asynchronous operation reports
   completion or an actionable conflict. Closing and reopening the dialog allows
   a retry after an interrupted request.

Only the private repository created by this instance's registration is accepted.
Its ownership marker, identity, default branch and disabled managed CI must
match. New source paths and a provenance marker are committed atomically with
`[skip ci]`. Existing paths are never overwritten. Retrying verifies matching
content, executable modes and import commit evidence before reporting success.
A maintainer edit requires inspection rather than a destructive reset.

The scaffold README remains unchanged. The original source README is placed at
`.system-bootstrapper/SOURCE_README.md`. The original upstream `.gitlab-ci.yml`
is preserved byte-for-byte, but GitLab's CI path continues to point at the
disabled `.system-bootstrapper/ci.yml`. No pipeline is started. The known safe
`SKIP_PREFLIGHT_CHECK=true` value is supplied separately under
`.system-bootstrapper/preflight.env`; local dotenv files are excluded.

The running interface, routing and Production URL are untouched. Beta and Review
remain disabled. Source initialization does not start builds or deployment;
[managed build activation](WIZARD_BUILD.md) is a separate explicit action.
Review/Beta deployment and
[Production promotion](../templates/project-bootstrap/wizard-production/README.md) are
separate explicit operations. Importing source does not promote an image.

## Build the immutable source package

Verify the committed source layout before building the System image. Historical
gitlinks are initialized only when the selected commit requires them:

```sh
system-bootstrapper source-checkout
system-bootstrapper source-prepare
```

The host CLI `start --checkout /absolute/reviewed/source` invokes preparation before Compose builds the System
image. Manual System image builds must run the same command first. The image
build validates the generated manifest and file hashes; it fails if preparation
was omitted. Do not commit the generated `snapshot.json`.

Preparation reads the regular Wizard tree or historical Wizard gitlink committed
in the selected System HEAD. Dirty checkout files, untracked files and a different checked-out Wizard
branch cannot change the snapshot. It preserves binary bytes and executable
modes, rejects symlinks and nested submodules, and excludes dotenv files,
credential file conventions, seeds, dependency directories and build outputs.
Review committed application source as usual; filename filtering is not a
secret scanner for arbitrary source code.

Node on the host is optional. If unavailable, preparation builds the reviewed
`bootstrapper` runtime recipe as `system-bootstrapper-source-tools:local`, then
runs its Node/Git tools with network disabled and source/Git-object mounts
read-only. Linked Git worktrees require their referenced metadata directories
to remain accessible. No Docker socket is mounted in the packaging container.

## State and recovery

The existing private Wizard project configuration contains the versioned
`wizardWorkflow` receipt: operation, source revision, manifest hash, phase,
import commit and safe failure message. Registration and repository identity
are preserved. Existing server-owned project preservation carries the complete
receipt across Push and restart. Retry inspects the repository after a lost
response rather than issuing another import commit. Source revision upgrades
after a reserved import require a separate reviewed operation.

If the source snapshot is missing, prepare it and rebuild the matching System
image. For ownership, path or CI conflicts, inspect the repository and local
registration first. Do not delete/recreate a repository or reset credentials to
make initialization pass.

## Isolated verification

After compiling Sync and generating the snapshot, run:

```sh
node tests/wizard/source-package.js
node tests/wizard/source-workflow.js
node tests/gitlab/source-import.js
```

The package test creates disposable Git repositories. The workflow test uses a
temporary private configuration and stubbed transport. The native import/status
test uses an in-memory GitLab API fixture. These tests never contact the running
GitLab or mutate the platform. Run the Wizard checks with the Node/npm versions
declared in `apps/wizard/package.json`: `npm ci`, `npm run lint`, `npm test`,
`npm run build` and `npm run test:config-export`. The managed build recipe selects
the matching source toolchain profile; historical reservations retain their
exact recipe hashes.
