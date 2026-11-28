import { environment, shellValue } from './Environment';

/** Descriptive backup evidence only. Never apply these fields to configuration. */
export function recoveryMetadata(
  content: string,
  observation: any = null,
  now = new Date(),
  importedBackup: any = null,
  seedAssociation: any = null,
): any {
  const values = Object.fromEntries(
    environment(content).map(([key, value]) => [key, shellValue(value)]),
  );
  const savedImages = Object.fromEntries(
    Object.entries({
      controller: 'BOOTSTRAPPER_IMAGE',
      wizard: 'WIZARD_IMAGE',
      gitlab: 'GITLAB_IMAGE',
      runner: 'GITLAB_RUNNER_IMAGE',
      runnerHelper: 'GITLAB_RUNNER_HELPER_IMAGE',
      nginx: 'NGINX_IMAGE',
    }).map(([role, key]) => [
      role,
      {
        setting: key,
        reference: values[key] ?? null,
        status: values[key] ? 'saved' : values[key] === '' ? 'empty' : 'unspecified',
      },
    ]),
  );
  const matched = validSeedAssociation(seedAssociation);
  const requiresBetaBinding = matched && seedAssociation.systemBetaBinding !== undefined;
  return {
    format: 'system-configuration-recovery-v1',
    createdAt: now.toISOString(),
    scope: 'configuration-only',
    savedImages,
    importedBackup,
    recoveryTools: {
      minimumSystemProductVersion: requiresBetaBinding ? '2.1.0' : '1.0.0',
      backupFormat: 'system-configuration-recovery-v1',
      extendedConfigurationZipRequired: true,
      note: requiresBetaBinding
        ? 'Recover the saved System Beta binding with an accepted controller that supports paired binding recovery.'
        : 'Recovery-tool compatibility is separate from saved runtime image selection; older controllers may reject the metadata entries.',
    },
    observedRuntime:
      observation?.format === 'system-runtime-observation-v1'
        ? observation
        : {
            format: 'system-runtime-observation-v1',
            status: 'unavailable',
            observedAt: null,
            reason: 'No authenticated runtime observation accompanies this configuration.',
            system: null,
            wizard: null,
            images: {},
          },
    seed: matched
      ? seedAssociation
      : {
          status: 'matching-completed-seed-required',
          generation: null,
          manifest: null,
          verified: false,
          reason:
            'This export neither contains nor verifies persistent service data or a Seed association.',
        },
  };
}

export function validSeedAssociation(value: any): boolean {
  return (
    value?.format === 'system-backup-pair-v1' &&
    value.status === 'matched-completed-seed' &&
    value.verified === true &&
    /^[a-f0-9]{32}$/.test(value.operation) &&
    /^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(value.generation) &&
    value.manifest === `snapshots/${value.generation}/manifest.json` &&
    /^[a-f0-9]{64}$/.test(value.manifestSha256) &&
    !Number.isNaN(Date.parse(value.completedAt)) &&
    !Number.isNaN(Date.parse(value.capturedAt)) &&
    Array.isArray(value.configurationFiles) &&
    value.configurationFiles.length > 0 &&
    value.configurationFiles.length <= 1000 &&
    value.configurationFiles[0]?.filename === '.docker.env' &&
    (value.systemBetaBinding === undefined ||
      (typeof value.systemBetaBinding?.content === 'string' &&
        typeof value.systemBetaBinding.sha256 === 'string' &&
        /^[a-f0-9]{64}$/.test(value.systemBetaBinding.sha256) &&
        value.configurationFiles.some(
          (file: any) => file?.filename === '.projects.env/.wizard.env',
        ))) &&
    new Set(value.configurationFiles.map((file: any) => file.filename)).size ===
      value.configurationFiles.length &&
    value.configurationFiles.every(
      (file: any) =>
        /^(?:\.docker\.env|\.projects\.env\/\.[A-Za-z0-9_.-]+\.env)$/.test(file.filename) &&
        /^[a-f0-9]{64}$/.test(file.sha256),
    )
  );
}

export function recoveryGuide(metadata: any): string {
  const matched = validSeedAssociation(metadata.seed);
  const association = matched
    ? 'The coordinated workflow recorded the generation and manifest checksum in recovery.json. Check them against the retained Seed and compare configurationFiles with the ENV entries in this ZIP.'
    : 'No matching Seed has been inferred or verified by this configuration export.';
  const binding =
    matched && metadata.seed.systemBetaBinding !== undefined
      ? ' This pair also carries the saved authorization for a specific System Beta candidate. Recover it with accepted System 2.1.0 or later tools that support this binding. Older helpers can restore ENV files while omitting that authorization.'
      : '';
  return `# Restore this configuration with a matching completed Seed

Backup: ${metadata.createdAt}
Format: ${metadata.format}

Protect this configuration ZIP as a secret. Keep its matching physical Seed
and immutable image payloads independently. A reference does not preserve an image payload.

1. Read recovery.json or the identical recovery object in bootstrapper.json.
   savedImages records configuration, while observedRuntime describes what an
   authenticated Fetch could observe at its recorded time. importedBackup is
   historical evidence. Opening or pushing this configuration grants no Beta
   authorization and starts no migration.
2. Verify the completed Seed's generation, manifest, timestamp and exact
   GitLab image against your recovery records. ${association}${binding}
3. Fetch the recorded System source commit and verify its Wizard identity.

   git clone https://github.com/kihyoun/system.git
   cd system
   git checkout --detach <recorded-System-source-revision>

   For system-monorepo-v2, check the apps/wizard tree. For system-monorepo-v1,
   check the wizard tree. Historical gitlink releases also require their
   recorded Wizard submodule commit. For those releases, run
   git submodule update --init --recursive in the verified checkout.
4. Pull the recorded immutable image digests or load verified image archives.
   A private Wizard image can also be recovered from its matching restored
   registry. Verify that the selected GitLab image matches the Seed.
5. Select accepted recovery tools that support this extended ZIP and the
   selected Seed. Read recoveryTools.minimumSystemProductVersion for this
   bundle. The saved controller image identifies a runtime and may differ
   from the recovery-tool image. Follow Prepare-Host.md in the verified
   tool checkout to prepare the registered host CLI and its offline dependencies.
   Retain verified Node 24.22.0, npm 11.19.1 and the accepted CLI package
   before maintenance. For a 2.1 source build, run npm ci and npm run build
   in apps/bootstrapper.
   The following commands use the 2.1 CLI. Run them from the verified checkout
   on the replacement host. Mount the backup medium and set its identity and
   fresh live storage in /etc/system-bootstrapper/persistence.env.

   sudo system-bootstrapper host-bootstrap install-host --checkout "$PWD"
   sudo env PERSISTENCE_ENV_FILE=/etc/system-bootstrapper/persistence.env system-bootstrapper persistence --checkout "$PWD"
   sudo system-bootstrapper restore --checkout "$PWD" --image <accepted-controller-image> --persistence-env /etc/system-bootstrapper/persistence.env --configuration-backup <absolute-path-to-this-ZIP> --check-only

   Repeat restore without --check-only after reviewing validation. Do not start
   writers first. Restore refuses existing live data. Use the selected version's
   documented commands when running historical recovery tools.
6. Follow docs/RECOVERY_CONTRACT.md in the tool checkout to prepare certificate
   challenge and renewal paths. After recovery, start the selected runtime with
   sudo system-bootstrapper start --checkout "$PWD" and verify authenticated
   Fetch, TLS, GitLab, registry data and runner CI.

Full procedure: https://github.com/kihyoun/system/blob/master/docs/RECOVERY_CONTRACT.md
The matching source checkout is the authoritative version of that procedure.
`;
}

/** Retain one historical record; never grow a nested chain or retain Seed claims. */
export function importedRecovery(value: any): any {
  if (
    value?.format !== 'system-configuration-recovery-v1' ||
    JSON.stringify(value).length > 1024 * 1024
  )
    return null;
  return {
    format: value.format,
    status: 'imported-unverified',
    createdAt: value.createdAt || null,
    savedImages: value.savedImages || null,
    observedRuntime: value.observedRuntime || null,
    recoveryTools: value.recoveryTools || null,
  };
}
