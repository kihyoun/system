import { describe, expect, it } from 'vitest';
import { readControllerVersion, readWizardBuildMetadata } from './buildMetadata';

const wizard = {
  version: '3.4.5',
  revision: 'a'.repeat(40),
  createdAt: '2026-01-02T03:04:05.000Z',
  buildId: '42',
};

describe('public runtime metadata', () => {
  it('decodes immutable Wizard metadata independently from the running Controller', () => {
    expect(readWizardBuildMetadata(wizard)).toEqual(wizard);
    expect(readControllerVersion({ version: '2.9.1' })).toBe('2.9.1');
    expect(readWizardBuildMetadata({ ...wizard, buildId: undefined })?.buildId).toBeUndefined();
  });

  it('discards unavailable, malformed and additional fields', () => {
    for (const value of [
      null,
      { ...wizard, version: 'latest' },
      { ...wizard, revision: 'a'.repeat(8) },
      { ...wizard, buildId: 'https://example.test/job/42' },
      { ...wizard, createdAt: '2026-02-31T03:04:05.000Z' },
      { ...wizard, createdAt: '2026-01-02T03:04:05+01:00' },
      { ...wizard, token: 'extra' },
    ]) {
      expect(readWizardBuildMetadata(value)).toBeUndefined();
    }
    for (const value of [
      null,
      {},
      { version: null },
      { version: '02.1.0' },
      { version: '2.1.0', host: 'private' },
    ]) {
      expect(readControllerVersion(value)).toBeUndefined();
    }
  });
});
