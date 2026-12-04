# Changelog

Versions follow [Semantic Versioning](https://semver.org/). A version belongs to
one accepted System source revision and tested controller/Wizard image attempt.

## 2.2.0

The direct upgrade path from 2.1.1 updates the Controller and Wizard together
and retains the selected GitLab and Runner images. Use the verified 2.2.0 CLI
and checkout for planning, apply and paired recovery.

### Features

- Deploy a tested Wizard candidate to the configured Beta host from an open
  same-project merge request. The manual GitLab job selects the verified
  candidate image and the most recently started eligible deployment takes
  precedence on the shared Beta host.

## 2.1.1

The supported direct predecessor is 2.1.0. The Controller and Wizard update
together and retain their GitLab and Runner image selections. Use the verified
2.1.1 CLI and checkout for planning, apply and paired recovery.

### Fixes

- Compare GitLab job artifact descriptors in a stable order across the list
  and detail APIs. Retain archives with duplicate descriptor identities and
  stop removal when artifact identity or protected dependencies cannot be verified.

## 2.1.0

The supported direct predecessor is 2.0.1. The Controller and Wizard update as a
pair and retain their existing GitLab and runner image selections. Use the
verified target CLI for the transition to the nested application layout. Keep
the previous CLI, paired images, configuration ZIP and matching physical Seed
until independent restore verification succeeds.

- The host CLI reports service status, bounded logs and running image versions.
  Coordinated backup operations now support progress, named export and external
  delta synchronization.
- Physical Seeds support verified immutable generations and configurable
  retention. The recovery CLI can test a selected pair in an isolated GitLab
  clone and check a known project commit.
- The installation can verify and atomically select a new public CLI runtime,
  with recovery of the previous selection.

## 2.0.1

### Fixes

- Normalize both public DockerHub references during host CLI installation while
  preserving release identity and digest checks.
- Retry npm registry verification after a successful publish until the immutable
  package is visible, and reject conflicting package integrity immediately.
- Give GitLab checkpoint creation and restoration an explicit longer data I/O
  budget and remove the redundant outer helper deadline for these operations.
- Recover an interrupted pre-checkpoint GitLab upgrade when the original GitLab
  container is stopped; resolve its current address before restarting dependents.
- Declare the direct 1.2.0 to 2.0.1 upgrade with the same reviewed GitLab and
  Runner transition. Require matching 2.0.1 candidate evidence before publication.

## 2.0.0

### Architecture and distribution

- Include the Wizard as a regular directory in the System repository, retaining
  its source history. New releases bind both images to one System commit and an
  explicit Wizard tree; historical releases retain their separate Wizard commit.
- Consolidate platform operations in shared TypeScript services and Nest modules,
  with offline host entry points and the public `@systembootstrapper/cli` package.
- Preserve the Wizard HTTP API, independent configuration exports and the
  Harvest/Seed storage model, including durable operation leases and recovery.
- Replace System-specific MR Review environments with an optional reusable
  Wizard Beta using the existing accepted candidate image. Ordinary projects
  retain Review Apps, Beta and Production.

### Platform and interface

- Update GitLab CE from 19.5.3 to 19.6.1 with the reviewed Runner/Helper pair.
  Database migration requires the documented checkpoint and recovery procedure.
- Apply shared formatting conventions to maintained Wizard, Sync and operations
  sources, and show the original System Cube in the CLI and browser console.
- Use the double-Cube favicon in the Wizard.

### Migration

- Use the versioned host instructions and reviewed upgrade path. Prepare the
  accepted runtime and recovery artifacts before maintenance; recovery must not
  depend on a running GitLab, Sync service or an available npm registry.
- Existing saved configuration remains authoritative. Legacy System Review
  reservations require explicit owned-resource cleanup before configuring Beta.
- Old accepted image/source metadata remain versioned and supported; a new shared
  source identity must never be substituted into historical release evidence.

## 1.2.0

### Features

- Upgrade supported official releases through a deliberate public preflight and
  paired controller/Wizard update, retaining matching backups and recovery inputs.
- Select installed and target versions in the offline Wizard Docs migration guide.
- Configure exact application aliases with canonical redirects, preserved request
  paths and query strings, TLS coverage and direct HTTP-01 challenge handling.
- Review configuration Push impact and apply application-only routing edits
  without restarting GitLab or existing application containers.
- Inspect host CPU/kernel compatibility for selected MongoDB images and configure
  bounded Docker logging for platform services, proxies, runners and new projects.
- Structure the internal Sync API with NestJS modules, controllers and injectable
  services while preserving existing HTTP, configuration and operational contracts.

### Security and verification

- Restrict browser origins, bound Sync request and authentication attempts, harden
  configuration/backup paths and return structured errors without stack traces.
- Replace deprecated CryptoJS with Node's built-in secure random generator and
  update compatible Sync lint/upload dependencies.
- Require pinned, isolated CodeQL analysis with complete source coverage and no
  findings before accepting new runtime releases.
- Extend the existing candidate checks for application routing, backup/recovery,
  certificate renewal and bounded log rotation; retain the mandatory merge gates.
- Update the complete English, German and Korean Wizard documentation.

## 1.1.3

### Fixes

- Start and reload application routing when Review, Beta or Production hosts
  are disabled, while preserving failures in enabled route rendering.
- Resume pending project setup after Fetch without treating its receipt as a
  configuration change or replacing edits in the already bound repository.
- Refresh unavailable Alpine Docker CLI and Git package pins for candidate
  builds without changing historical build recipes.
- Serve HTTP-01 challenges for exact HTTP application hosts so certificates
  can be issued before switching an existing application to HTTPS.
- Repair an already stopped public controller through the accepted paired-update
  workflow, retaining strict state guards, full post-start verification and a
  stopped rollback that does not run the previously failed code.

### Documentation and verification

- Document application certificate issuance, deployment and renewal, including
  browser-data boundaries when changing HTTP origins to HTTPS.
- Verify every environment combination during start and reload, and exercise
  application HTTPS hostname validation, SPA routing and byte-range responses
  in the existing isolated NGINX probe.
- Update the integrated English, German and Korean guides.

## 1.1.2

### Fixes

- Batch independent guided-preview evidence reads while retaining fresh
  plan/apply verification, bounded responses and temporary-credential cleanup.
- Resolve dependent source discovery in one bounded native read and allow two
  resource-limited CI jobs within the existing disposable candidate ceiling.
- Require the native import, adoption, Review, regular merge and Beta lifecycle
  in the existing disposable System gate, with source/image/CI lineage retained
  through cold recovery and artifact publication.
- Reuse the verified merged Wizard artifact for uncached private-image recovery,
  avoiding a separate recovery-image build.
- Retain explicit source-built installation provenance without claiming an
  accepted public release or changing Production selection.
- Keep the Korean language and theme controls in one desktop toolbar row,
  preserving the header height when switching languages.

### Documentation

- Explain native preview evidence, source-built prerequisites and recovery
  boundaries in the integrated English, German and Korean guides.

## 1.1.1

### Fixes

- Start the guided preview import's native default-branch pipeline before
  transferring historical branches and tags. Preserve exact source history,
  safe partial-import resumption and operator changes without starting obsolete
  historical pipelines or inheriting Auto DevOps for newly imported projects.
- Allow authenticated configuration ZIP downloads from the private backup
  directory while retaining helper-completion, file-type and checksum checks.
- Handle a process exiting during upgrade-watchdog inspection without hiding
  unrelated I/O or permission failures or weakening operation ownership checks.
- Bound disposable GitLab web workers through its supported configuration so
  nested test platforms retain their CPU and memory limits on larger hosts.

### Upgrade and recovery

- Existing configuration and Seed formats remain unchanged. Use the reviewed
  paired controller/Wizard update and retain the previous images and matching
  recovery inputs before promotion.

## 1.1.0

### Features

- Optional guided setup for a fresh installation's Wizard Review and Beta
  environments, using explicit project/host selection and real source, build and
  browser evidence while retaining the accepted public Production image.
- A coordinated Harvest and configuration ZIP workflow, with exact backup-pair
  metadata, resumable downloads and clear partial-failure status.
- Read-only operational credential expiry, renewal guidance and on-demand
  configured registry/runner diagnostics in the connected Wizard.

### Interface and documentation

- A shorter Overview introduction and a slightly smaller slogan, in English,
  German and Korean, with the existing installation actions preserved.
- Integrated guides for previews, backup pairs, credential expiry and
  connectivity diagnostics in all three languages.
- Korean as an additional Wizard language, including the complete integrated
  handbook, with the English repository documentation retained as the source.

### Upgrade and recovery

- Existing configuration and Seed formats remain supported. Preview intent and
  recovery metadata stay descriptive; imports do not provision or deploy services.
- Back up configuration and persistent data through the native procedures before
  promotion. Retain the previous accepted images and matching recovery inputs.

## 1.0.0

The first supported System product release establishes the public contract; it
does not renumber historical source commits or earlier image publications.

### Features

- Public accepted-release metadata, GitHub release notes and a thin Ubuntu
  Quickstart using the tested controller and matching Wizard by immutable digest.
- Configuration JSON/ZIP recovery metadata and a readable restore guide, with
  saved image settings separated from available running-image observations.
- Concise installation entry points and integrated operator documentation.

### Fixes and security

- Maintained dependency and runtime image pins with required native checks.
- Protected, retry-safe public publication without rebuilding accepted images.

### Upgrade and recovery

- Existing installations use the native reviewed controller promotion and GitLab
  migration tools; the fresh-host Quickstart refuses existing installation state.
- Configuration metadata is descriptive and never changes operational settings.
  Retain a matching completed Harvest Seed and recoverable image payloads.
- See [release policy](docs/RELEASES.md), [Quickstart](docs/QUICKSTART.md) and
  [recovery](docs/RECOVERY_CONTRACT.md) for required inputs and rollback boundaries.
