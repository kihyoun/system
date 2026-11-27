import { imageId, record } from './sourceIdentity';

type PublicationScope = 'public' | 'successor';
type AliasReason =
  | 'foreign-local-alias'
  | 'alias-identity-unverified'
  | 'created-alias-identity-unverified'
  | 'alias-cleanup-ownership-changed'
  | 'alias-cleanup-readback-unverified'
  | 'alias-cleanup-incomplete';

export class PublicationAliasFailure extends Error {
  constructor(
    scope: PublicationScope,
    readonly reason: AliasReason,
    options?: ErrorOptions,
  ) {
    super(
      reason === 'foreign-local-alias'
        ? 'Refusing to replace an unrelated local image alias.'
        : `${scope}-publication-${reason}`,
      options,
    );
  }
}

/** Track only aliases absent before this publication attempted to create them. */
export function publicationAliases(scope: PublicationScope, docker: (...args: string[]) => string) {
  const created: [string, string][] = [];

  function observe(reference: string): string | undefined {
    const listed = docker(
      'image',
      'ls',
      '--no-trunc',
      '--filter',
      'reference=' + reference,
      '--format',
      '{{.ID}}',
    ).trim();

    if (!listed) {
      return undefined;
    }

    if (!imageId(listed)) {
      throw new PublicationAliasFailure(scope, 'alias-identity-unverified');
    }

    try {
      const rows: unknown = JSON.parse(docker('image', 'inspect', reference));

      if (Array.isArray(rows) && rows.length === 1 && record(rows[0]).Id === listed) {
        return listed;
      }
    } catch (error) {
      throw new PublicationAliasFailure(scope, 'alias-identity-unverified', { cause: error });
    }
    throw new PublicationAliasFailure(scope, 'alias-identity-unverified');
  }

  function stage(source: string, reference: string, expected: string): void {
    const current = observe(reference);

    if (current !== undefined && current !== expected) {
      throw new PublicationAliasFailure(scope, 'foreign-local-alias');
    }

    if (current === undefined) {
      // A lost Docker response can still leave the alias on the daemon.
      created.push([reference, expected]);
      docker('tag', source, reference);

      if (observe(reference) !== expected) {
        throw new PublicationAliasFailure(scope, 'created-alias-identity-unverified');
      }
    }
  }

  function remove(reference: string, expected: string): void {
    const readback = (failure?: { error: unknown }) => {
      try {
        return observe(reference);
      } catch (error) {
        throw new PublicationAliasFailure(scope, 'alias-cleanup-readback-unverified', {
          cause: failure
            ? new AggregateError([failure.error, error], 'alias-removal-and-readback-failed')
            : error,
        });
      }
    };
    let current = readback();
    let failure: { error: unknown } | undefined;
    for (let attempt = 0; current && attempt < 2; attempt++) {
      if (current !== expected) {
        throw new PublicationAliasFailure(scope, 'alias-cleanup-ownership-changed');
      }

      try {
        docker('image', 'rm', reference);
        failure = undefined;
      } catch (error) {
        failure = { error };
      }
      current = readback(failure);
    }

    if (current) {
      throw new PublicationAliasFailure(
        scope,
        current === expected ? 'alias-cleanup-incomplete' : 'alias-cleanup-ownership-changed',
        { cause: failure?.error },
      );
    }
  }

  function cleanup() {
    const failures: { reference: string; error: unknown }[] = [];
    for (const [reference, expected] of [...created].reverse()) {
      try {
        remove(reference, expected);
      } catch (error) {
        failures.push({ reference, error });
      }
    }
    return failures;
  }

  return { observe, stage, cleanup };
}
