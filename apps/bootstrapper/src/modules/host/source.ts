import { sourceWizardPaths } from '../../common/runtime/sourceLayout';
import { readSourceIdentity, revision, wizardTreeEntry } from '../release/sourceIdentity';
import { HostInstallService, requireValue } from './install';
export class HostSourceService {
  constructor(readonly host = new HostInstallService()) {}

  verifyObjects(input: unknown, checkout: string): void {
    let source;
    try {
      source = readSourceIdentity(input);
    } catch {
      throw Error('invalid-successor-source-identity');
    }
    const git = (...args: string[]) =>
      this.host.run('git', ['--no-replace-objects', '-C', checkout, ...args]).trim();
    requireValue(
      git('rev-parse', source.sourceRevision + '^{commit}') === source.sourceRevision &&
        git('rev-parse', source.sourceRevision + '^{tree}') === source.sourceTree,
      'successor-checkout-tree-mismatch',
    );
    requireValue(
      git('ls-tree', source.sourceRevision, ...sourceWizardPaths) === wizardTreeEntry(source),
      'successor-checkout-gitlink-mismatch',
    );
  }

  verifyCheckout(input: unknown, checkout: string): void {
    let source;
    try {
      source = readSourceIdentity(input);
    } catch {
      throw Error('invalid-successor-source-identity');
    }
    requireValue(
      !this.host.run('git', ['-C', checkout, 'status', '--porcelain']).trim(),
      'successor-checkout-is-modified',
    );
    requireValue(
      this.host.run('git', ['-C', checkout, 'rev-parse', 'HEAD']).trim() === source.sourceRevision,
      'successor-checkout-revision-mismatch',
    );
    this.verifyObjects(source, checkout);
  }

  verifyAncestry(earlier: unknown, later: unknown, checkout: string): void {
    requireValue(revision(earlier) && revision(later), 'staged-controller-source-identity-invalid');
    try {
      this.host.run('git', [
        '--no-replace-objects',
        '-C',
        checkout,
        'merge-base',
        '--is-ancestor',
        earlier,
        later,
      ]);
    } catch {
      throw Error('staged-controller-source-is-not-descendant');
    }
  }
}
