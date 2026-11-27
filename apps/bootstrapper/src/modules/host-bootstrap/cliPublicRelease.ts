import { productVersion } from '../../common/runtime/productVersion';
import { isMonorepoSourceLayout } from '../../common/runtime/sourceLayout';
import { acceptedMetadata, requireValue, writePrivate } from '../host/install';
import { PublicReleaseAssetsService } from '../host/publicReleaseAssets.service';
import { readPrivateInput } from '../host/privateInput';
import { acceptedCliArtifact } from '../release/githubCliArtifact';
import { boundedResponse, publicationHash } from '../release/githubTransport';
import { readNpmReceipt } from '../release/npmIdentity';
import { positive, record, revision } from '../release/sourceIdentity';
import { Injectable } from '@nestjs/common';
import path from 'node:path';

const publisher = 'kihyoun/system';
const repository = 'https://github.com/' + publisher + '.git';
const maxArtifact = 128 * 1024 ** 2;
export const releaseTag = (tag: string): string => {
  const version = productVersion(tag.slice(1));
  requireValue(tag === 'v' + version, 'cli-update-exact-version-tag-required');
  return version;
};

/** Read back exactly the release published by the canonical public presenter. */
@Injectable()
export class CliPublicRelease {
  constructor(
    readonly assets = new PublicReleaseAssetsService(),
    readonly request: typeof fetch = fetch,
  ) {}

  private async api(route: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const timeout = AbortSignal.timeout(30000);
    const response = await this.request('https://api.github.com/repos/' + publisher + route, {
      redirect: 'error',
      credentials: 'omit',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'System-Bootstrapper' },
    });
    requireValue(response.ok, 'cli-update-public-release-unavailable');
    return record(JSON.parse((await boundedResponse(response, 1024 * 1024)).toString()));
  }

  manifest(directory: string, tag: string) {
    const version = releaseTag(tag);
    const file = path.join(directory, 'accepted-release.json');
    const bytes = readPrivateInput(file, 1024 * 1024, { owner: 0, mode: 0o600 });
    const release = record(JSON.parse(bytes.toString()));
    const source = record(release.source);
    const receipt = readNpmReceipt(record(release.quickstart).cli);
    requireValue(
      release.version === version &&
        release.tag === tag &&
        receipt.version === version &&
        source.repository === repository &&
        source.revision === receipt.sourceRevision &&
        source.tree === receipt.sourceTree &&
        isMonorepoSourceLayout(source.sourceLayout) &&
        revision(source.wizardSourceTree),
      'cli-update-release-source-mismatch',
    );
    const images = record(release.images);
    acceptedMetadata(
      file,
      {
        sourceCommit: receipt.sourceRevision,
        sourceTree: receipt.sourceTree,
        sourceLayout: source.sourceLayout,
        wizardSourceTree: source.wizardSourceTree,
      },
      String(record(images.controller).reference),
      String(record(images.wizard).reference),
    );
    return { version, receipt, manifestSha256: publicationHash(bytes) };
  }

  async stage(directory: string, tag: string, signal?: AbortSignal) {
    const version = releaseTag(tag);
    const published = await this.api('/releases/tags/' + tag, signal);
    requireValue(
      published.tag_name === tag &&
        published.draft === false &&
        published.prerelease === false &&
        positive(published.id) &&
        Array.isArray(published.assets),
      'cli-update-stable-public-release-required',
    );
    const listed = published.assets.map(record);
    const asset = (name: string, limit: number) => {
      const found = listed.filter((entry) => entry.name === name);
      requireValue(
        found.length === 1 &&
          found[0].browser_download_url ===
            'https://github.com/' + publisher + '/releases/download/' + tag + '/' + name,
        'cli-update-public-asset-missing',
      );
      return this.assets.load(publisher, tag, name, { limit, signal });
    };
    const name = 'system-release-' + tag + '.json';
    const [bytes, checksum] = await Promise.all([
      asset(name, 1024 * 1024),
      asset(name + '.sha256', 512),
    ]);
    requireValue(
      checksum.toString() === publicationHash(bytes) + '  ' + name + '\n',
      'cli-update-release-checksum-mismatch',
    );
    writePrivate(path.join(directory, 'accepted-release.json'), bytes);
    const selected = this.manifest(directory, tag);
    const { receipt } = selected;
    const [target, commit] = await Promise.all([
      this.api('/git/ref/tags/' + tag, signal),
      this.api('/git/commits/' + receipt.sourceRevision, signal),
    ]);
    requireValue(
      target.ref === 'refs/tags/' + tag &&
        record(target.object).type === 'commit' &&
        record(target.object).sha === receipt.sourceRevision &&
        commit.sha === receipt.sourceRevision &&
        record(commit.tree).sha === receipt.sourceTree,
      'cli-update-public-source-revision-mismatch',
    );
    const archive = await asset(receipt.filename, maxArtifact);
    acceptedCliArtifact(receipt, archive, {
      version,
      sourceRevision: receipt.sourceRevision,
      sourceTree: receipt.sourceTree,
      pipelineId: receipt.pipelineId,
      packageJobId: receipt.packageJobId,
    });
    writePrivate(path.join(directory, 'accepted-cli.tgz'), archive);
    return selected;
  }
}
