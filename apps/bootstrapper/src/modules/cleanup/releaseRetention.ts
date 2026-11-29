import path from 'node:path';
import { checkoutResource } from '../../common/runtime/checkoutLayout';
import { isDeepStrictEqual } from 'node:util';
import { type ProcessRunner, nativeProcess } from '../../common/runtime/process';
import { readPrivateInput } from '../host/privateInput';
import { PublicReleaseAssetsService } from '../host/publicReleaseAssets.service';
import { semver, upgradePath, validateUpgradeGraph } from '../host/upgradeGraph';
import {
  publicationApi,
  publicationHash,
  requirePublication as requireValue,
} from '../release/githubTransport';
import { imageId, positive, readSourceIdentity, record, revision } from '../release/sourceIdentity';
import { gitlabId, type GitlabCleanupClient } from './gitlabCleanupClient';
import type { CleanupContext } from './types';
import { retentionInputs } from './retentionInputs';

type Row = Record<string, unknown>;
const stableTag = /^v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/;
const sha256 = /^[a-f0-9]{64}$/;
const publicImage = /^(?:docker\.io\/)?[a-z0-9_-]+\/[a-z0-9._-]+@(sha256:[a-f0-9]{64})$/;

export interface ReleaseRetention {
  versions: Set<string>;
  revisions: Set<string>;
  pipelineIds: Set<number>;
  jobIds: Set<number>;
  digests: Set<string>;
  /** The operator reviewed dependencies outside GitLab, including installations and recovery. */
  externalDependenciesReviewed: boolean;
  nextMatchesDefault: boolean;
}

interface PublishedRelease {
  version: string;
  revision: string;
  tag: PublicTag;
  metadata: Row;
  digests: string[];
  jobId: number;
}

interface PublicTag {
  objectId: string;
  commitId: string;
  annotated: boolean;
}

function addPins(retention: ReleaseRetention, context: CleanupContext): void {
  const filename = context.env.SYSTEM_CLEANUP_RETAIN_FILE;
  let manifest = retentionInputs(context)?.manifest;

  if (filename) {
    requireValue(!manifest && path.isAbsolute(filename), 'cleanup-retention-file-must-be-absolute');
    manifest = readPrivateInput(filename, 1024 * 1024).toString();
  }

  if (!manifest) {
    return;
  }

  let pins: Row;
  try {
    pins = record(JSON.parse(manifest));
  } catch {
    throw Error('cleanup-retention-dependencies-invalid');
  }

  requireValue(
    pins.format === 'system-ci-retention-v1' &&
      pins.projectId === Number(context.projectId) &&
      Array.isArray(pins.revisions) &&
      pins.revisions.every(revision) &&
      Array.isArray(pins.pipelineIds) &&
      pins.pipelineIds.every(positive) &&
      Array.isArray(pins.jobIds) &&
      pins.jobIds.every(positive) &&
      Array.isArray(pins.digests) &&
      pins.digests.every(imageId),
    'cleanup-retention-dependencies-invalid',
  );
  for (const value of pins.revisions) {
    retention.revisions.add(value);
  }
  for (const value of pins.pipelineIds) {
    retention.pipelineIds.add(value);
  }
  for (const value of pins.jobIds) {
    retention.jobIds.add(value);
  }
  for (const value of pins.digests) {
    retention.digests.add(value);
  }
  retention.externalDependenciesReviewed = true;
}

export class ReleaseRetentionAuthority {
  private readonly verified = new WeakMap<
    CleanupContext,
    {
      repository: string;
      tag: string;
      current: PublishedRelease;
      proof: Row;
      predecessorTags: Map<string, PublicTag>;
    }
  >();

  constructor(
    private readonly request: typeof fetch = fetch,
    private readonly processes: ProcessRunner = nativeProcess,
  ) {}

  async resolve(
    context: CleanupContext,
    client: GitlabCleanupClient,
    project: Row,
  ): Promise<ReleaseRetention> {
    const repository = context.env.GITHUB_RELEASE_REPOSITORY;
    requireValue(
      typeof repository === 'string' &&
        /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(repository) &&
        !repository.split('/').some((part) => ['.', '..'].includes(part)),
      'cleanup-published-release-repository-required',
    );
    const retention: ReleaseRetention = {
      versions: new Set(),
      revisions: new Set(),
      pipelineIds: new Set(),
      jobIds: new Set(),
      digests: new Set(),
      externalDependenciesReviewed: false,
      nextMatchesDefault: false,
    };
    addPins(retention, context);

    // Derive the branch tip and MR heads from the authorized project, independently
    // of the worktree in which a protected maintenance job or manual run is executing.
    const branch = String(project.default_branch);
    const next = this.checkout(context);
    const [branchTip, mergeRequests, published] = await Promise.all([
      client.get('/repository/branches/' + encodeURIComponent(branch)).then(record),
      client.pages('/merge_requests?state=opened'),
      this.latest(repository, context),
    ]);
    const { current, proof, predecessorTags } = published;
    const branchRevision = record(branchTip.commit).id;
    requireValue(
      branchTip.name === branch && revision(branchRevision),
      'cleanup-next-branch-unknown',
    );
    retention.nextMatchesDefault = next.revision === branchRevision;
    retention.versions.add(next.version);
    retention.revisions.add(next.revision);
    retention.revisions.add(branchRevision);
    for (const merge of mergeRequests) {
      const head = record(merge.diff_refs ?? {}).head_sha;
      const pipeline = record(merge.head_pipeline ?? {});

      if (merge.state !== 'opened' || merge.target_project_id !== Number(context.projectId)) {
        throw Error('cleanup-merge-request-identity-unknown');
      }

      if (revision(merge.sha)) {
        retention.revisions.add(merge.sha);
      }

      if (revision(head)) {
        retention.revisions.add(head);
      }

      if (revision(pipeline.sha) && pipeline.project_id === Number(context.projectId)) {
        retention.revisions.add(pipeline.sha);
      }

      if (!revision(merge.sha) && !revision(head) && !revision(pipeline.sha)) {
        throw Error('cleanup-merge-request-head-unknown');
      }
    }

    this.addPublished(retention, current);
    const acceptance = record(current.metadata.acceptance);
    const release = record(proof.release);
    const gates = record(proof.publication);
    const source = readSourceIdentity(release);
    requireValue(
      proof.format === 'system-public-upgrade-provenance-v1' &&
        isDeepStrictEqual(proof.source, current.metadata.source) &&
        isDeepStrictEqual(proof.images, current.metadata.images) &&
        proof.version === current.version &&
        proof.originalEvidenceSha256 === acceptance.evidenceSha256 &&
        source.sourceRevision === current.revision &&
        source.sourceTree === record(current.metadata.source).tree &&
        source.sourceLayout === record(current.metadata.source).sourceLayout &&
        source.wizardSourceTree === record(current.metadata.source).wizardSourceTree &&
        source.wizardRevision === record(current.metadata.source).wizardRevision &&
        release.format === 'system-successor-release-v1' &&
        release.candidateJobId === current.jobId &&
        release.registryReference ===
          record(record(current.metadata.images).controller).reference &&
        release.wizardRegistryReference ===
          record(record(current.metadata.images).wizard).reference &&
        positive(release.projectId) &&
        positive(release.pipelineId) &&
        gates.protectedDefaultBranch === true &&
        gates.requiredMergeGate === true &&
        gates.nativePush === true &&
        Array.isArray(gates.jobs),
      'cleanup-published-release-provenance-mismatch',
    );
    const jobs = gates.jobs.map(record);
    requireValue(
      jobs.every(
        (job) =>
          positive(job.id) &&
          job.pipelineId === release.pipelineId &&
          job.sourceRevision === current.revision &&
          job.status === 'success' &&
          job.allow_failure === false,
      ) &&
        jobs.some((job) => job.name === 'test:platform-candidate' && job.id === current.jobId) &&
        jobs.some((job) => job.name === 'deploy:dockerhub') &&
        jobs.some((job) => job.name === 'deploy:github'),
      'cleanup-published-release-jobs-unverified',
    );

    if (release.projectId === Number(context.projectId)) {
      retention.pipelineIds.add(release.pipelineId);
      for (const job of jobs) {
        retention.jobIds.add(Number(job.id));
      }
    }

    // Transitive predecessors use the exact published or tracked graph for each
    // target. Include tag revisions even for historical releases predating accepted metadata.
    const currentGraph = validateUpgradeGraph(proof.graph);
    requireValue(
      currentGraph.versions.includes(current.version),
      'cleanup-current-upgrade-paths-unknown',
    );
    const predecessors = new Set(
      [
        ...currentGraph.versions.filter(
          (version) => upgradePath(currentGraph, version, current.version).status === 'supported',
        ),
        ...next.graph.versions.filter(
          (version) => upgradePath(next.graph, version, next.version).status === 'supported',
        ),
      ].filter((version) => version !== current.version),
    );
    const tags = new Map([[published.tag, current.tag]]);
    for (const version of predecessors) {
      const tag = 'v' + version;
      const publisherTag =
        predecessorTags.get(tag) ?? (await this.publicTag(repository, tag, context.signal));
      tags.set(tag, publisherTag);
      predecessorTags.set(tag, publisherTag);
      retention.versions.add(version);
      retention.revisions.add(publisherTag.commitId);
    }
    this.verifyPublicTags(repository, tags, context);
    return retention;
  }

  private async latest(repository: string, context: CleanupContext) {
    const origin = 'https://github.com';
    const base = '/' + repository + '/releases/';
    const deadline = AbortSignal.timeout(10000);
    const response = await this.request(origin + base + 'latest', {
      redirect: 'manual',
      cache: 'no-store',
      signal: context.signal ? AbortSignal.any([deadline, context.signal]) : deadline,
    });
    const location = response.headers.get('location');
    await response.body?.cancel();
    requireValue(
      [301, 302, 303, 307, 308].includes(response.status) && location,
      'cleanup-published-release-selection-unverified',
    );
    const url = new URL(location, origin);
    const tag = url.pathname.slice((base + 'tag/').length);
    requireValue(
      stableTag.test(tag) && url.href === origin + base + 'tag/' + tag,
      'cleanup-published-release-selection-invalid',
    );
    const cached = this.verified.get(context);

    if (cached?.repository === repository && cached.tag === tag) {
      return cached;
    }

    const current = await this.published(repository, tag, context.signal);
    const assets = this.assets(context.signal);
    const upgrade = record(current.metadata.publicUpgrade);
    requireValue(
      upgrade.file === 'system-upgrade-v' + current.version + '.json' &&
        upgrade.format === 'system-public-upgrade-provenance-v1' &&
        typeof upgrade.sha256 === 'string' &&
        sha256.test(upgrade.sha256),
      'cleanup-published-release-provenance-required',
    );
    const proofBytes = await assets.load(repository, 'v' + current.version, upgrade.file);
    requireValue(
      publicationHash(proofBytes) === upgrade.sha256,
      'cleanup-published-release-provenance-hash-mismatch',
    );
    const proof = record(JSON.parse(proofBytes.toString()));
    const verified = {
      repository,
      tag,
      current,
      proof,
      predecessorTags: new Map<string, PublicTag>(),
    };
    this.verified.set(context, verified);
    return verified;
  }

  private checkout(context: CleanupContext) {
    const git = (...args: string[]) =>
      this.processes
        .run('git', args, {
          cwd: context.root,
          env: {
            PATH: context.env.PATH,
            HOME: '/nonexistent',
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_NO_REPLACE_OBJECTS: '1',
            GIT_TERMINAL_PROMPT: '0',
          },
          timeout: 5000,
          maxBuffer: 256 * 1024,
        })
        .stdout.trim();
    const head = git('rev-parse', '--verify', 'HEAD');
    requireValue(
      revision(head) &&
        (context.env.GITLAB_CI !== 'true' ||
          (head === context.env.CI_COMMIT_SHA && gitlabId(context.env.CI_PIPELINE_ID))),
      'cleanup-next-checkout-identity-mismatch',
    );
    const version = git('show', head + ':VERSION');
    requireValue(semver.test(version), 'cleanup-next-checkout-version-invalid');
    const graphPath = path.relative(
      context.root,
      checkoutResource(context.root, 'config/releases/upgrade-paths.json'),
    );
    const graph = validateUpgradeGraph(JSON.parse(git('show', head + ':' + graphPath)));
    return { revision: head, version, graph };
  }

  private anonymous(signal?: AbortSignal) {
    return publicationApi(
      'https://api.github.com',
      'System-Bootstrapper',
      'User-Agent',
      (input, options) =>
        this.request(input, {
          ...options,
          signal:
            signal && options?.signal
              ? AbortSignal.any([signal, options.signal])
              : (options?.signal ?? signal),
        }),
    );
  }

  private assets(signal?: AbortSignal) {
    return new PublicReleaseAssetsService((input, options) =>
      this.request(input, {
        ...options,
        signal:
          signal && options?.signal
            ? AbortSignal.any([signal, options.signal])
            : (options?.signal ?? signal),
      }),
    );
  }

  private async publicTag(
    repository: string,
    tag: string,
    signal?: AbortSignal,
  ): Promise<PublicTag> {
    const github = this.anonymous(signal);
    let ref = record(record(await github('/repos/' + repository + '/git/ref/tags/' + tag)).object);
    const objectId = ref.sha;
    requireValue(revision(objectId), 'cleanup-published-release-tag-unverified');
    const annotated = ref.type === 'tag';

    if (annotated) {
      const annotation = record(await github('/repos/' + repository + '/git/tags/' + objectId));
      requireValue(annotation.sha === objectId, 'cleanup-published-release-tag-unverified');
      ref = record(annotation.object);
    }

    requireValue(
      ref.type === 'commit' && revision(ref.sha),
      'cleanup-published-release-tag-unverified',
    );
    return { objectId, commitId: ref.sha, annotated };
  }

  private verifyPublicTags(
    repository: string,
    tags: Map<string, PublicTag>,
    context: CleanupContext,
  ): void {
    const refs: string[] = [];
    const expected: string[] = [];
    for (const [tag, proof] of tags) {
      const ref = 'refs/tags/' + tag;
      const peeled = ref + '^{}';
      refs.push(ref, peeled);
      expected.push(proof.objectId + '\t' + ref);

      if (proof.annotated) {
        expected.push(proof.commitId + '\t' + peeled);
      }
    }
    // REST proves the object types and targets when first seen. Re-read the
    // ref names and immutable object IDs together before each deletion.
    // A changed or missing ref stops this invocation.
    context.signal?.throwIfAborted();
    const result = this.processes.run(
      'git',
      [
        '-c',
        'protocol.allow=never',
        '-c',
        'protocol.https.allow=always',
        '-c',
        'http.followRedirects=false',
        '-c',
        'http.proxy=',
        '-c',
        'http.sslVerify=true',
        '-c',
        'credential.helper=',
        'ls-remote',
        '--quiet',
        '--exit-code',
        '--tags',
        '--',
        'https://github.com/' + repository + '.git',
        ...refs,
      ],
      {
        cwd: '/',
        env: {
          PATH: context.env.PATH,
          HOME: '/nonexistent',
          GIT_DIR: '/dev/null',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_TERMINAL_PROMPT: '0',
        },
        timeout: 10000,
        maxBuffer: 256 * 1024,
      },
    );
    context.signal?.throwIfAborted();
    const live = result.stdout.replace(/\n$/, '').split('\n');
    requireValue(
      isDeepStrictEqual(live.sort(), expected.sort()),
      'cleanup-published-release-tag-changed',
    );
  }

  private async published(
    repository: string,
    tag: string,
    signal?: AbortSignal,
  ): Promise<PublishedRelease> {
    const github = this.anonymous(signal);
    const listing = record(await github('/repos/' + repository + '/releases/tags/' + tag));
    requireValue(
      listing.tag_name === tag &&
        stableTag.test(tag) &&
        listing.draft === false &&
        listing.prerelease === false &&
        typeof listing.published_at === 'string' &&
        Number.isFinite(Date.parse(listing.published_at)) &&
        Array.isArray(listing.assets),
      'cleanup-published-stable-release-required',
    );
    const filename = 'system-release-' + tag + '.json';
    for (const name of [filename, filename + '.sha256', 'system-upgrade-' + tag + '.json']) {
      requireValue(
        listing.assets.filter((value) => {
          const asset = record(value);
          return (
            asset.name === name &&
            asset.browser_download_url ===
              'https://github.com/' + repository + '/releases/download/' + tag + '/' + name
          );
        }).length === 1,
        'cleanup-published-release-asset-required',
      );
    }
    const assets = this.assets(signal);
    const [bytes, checksum, taggedRevision] = await Promise.all([
      assets.load(repository, tag, filename),
      assets.load(repository, tag, filename + '.sha256'),
      this.publicTag(repository, tag, signal),
    ]);
    requireValue(
      checksum.toString() === publicationHash(bytes) + '  ' + filename + '\n',
      'cleanup-published-release-metadata-hash-mismatch',
    );
    const metadata = record(JSON.parse(bytes.toString()));
    const source = record(metadata.source);
    const acceptance = record(metadata.acceptance);
    const version = tag.slice(1);
    requireValue(
      metadata.format === 'system-accepted-release-v1' &&
        metadata.version === version &&
        metadata.tag === tag &&
        metadata.platform === 'linux/amd64' &&
        source.repository === 'https://github.com/' + repository + '.git' &&
        source.revision === taggedRevision.commitId &&
        revision(source.tree) &&
        acceptance.requiredChecksPassed === true &&
        acceptance.controllerWizardSameAttempt === true &&
        positive(acceptance.candidateJobId) &&
        typeof acceptance.evidenceSha256 === 'string' &&
        sha256.test(acceptance.evidenceSha256),
      'cleanup-published-release-identity-mismatch',
    );
    const images = record(metadata.images);
    const digests = ['controller', 'wizard'].map((role) => {
      const image = record(images[role]);
      const match = publicImage.exec(String(image.reference));
      requireValue(
        match && imageId(image.imageId) && imageId(image.configDigest),
        'cleanup-published-digest-invalid',
      );
      return match[1];
    });
    return {
      version,
      revision: taggedRevision.commitId,
      tag: taggedRevision,
      metadata,
      digests,
      jobId: acceptance.candidateJobId,
    };
  }

  private addPublished(retention: ReleaseRetention, release: PublishedRelease): void {
    retention.versions.add(release.version);
    retention.revisions.add(release.revision);
    for (const digest of release.digests) {
      retention.digests.add(digest);
    }
  }
}
