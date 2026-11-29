'use strict';

const { createHash } = require('node:crypto');
const { verifyWizardBuildOutput } = require('../../apps/bootstrapper/dist/common/runtime/buildMetadata');
const { guidedPublicUpgradeRoute } = require('../../apps/bootstrapper/dist/modules/release/publicUpgradeEvidence');
const { readRoutedMetadataEvidence, routedBuildStage } =
  require('../../apps/bootstrapper/dist/modules/release/routedMetadataEvidence');

function wizardRequest(candidate, route) {
  const url = new URL(route, candidate.url);
  const host = 'wizard.candidate.test';
  if (url.protocol === 'https:') url.hostname = host;
  return candidate.request(url.toString(), { headers: { Host: host } });
}

function jsonResponse(response, failure) {
  if (response.status === 200) {
    try { return JSON.parse(response.body); } catch {}
  }
  throw Error(failure);
}

async function verifyRoutedBuild(candidate, expected = candidate.spec.buildMetadata) {
  if (!expected?.controller || !expected.wizard) throw Error('candidate-build-metadata-required');
  const controller = await wizardRequest(candidate, '/controller-runtime.json');
  const version = jsonResponse(controller, 'routed-controller-version-mismatch');
  if (!version || Object.keys(version).length !== 1 || version.version !== expected.controller.version) {
    throw Error('routed-controller-version-mismatch');
  }
  const wizard = jsonResponse(await wizardRequest(candidate, '/wizard-build.json'), 'routed-wizard-build-metadata-unavailable');
  verifyWizardBuildOutput(wizard, expected.wizard);
  return { controllerVersion: version.version, wizard };
}

async function verifyPredecessorRoutes(candidate) {
  const previous = candidate.spec.publicUpgrade;
  if (previous?.metadata.source.sourceLayout === 'system-monorepo-v2') {
    if (!previous.buildMetadata) throw Error('previous-public-build-metadata-required');
    return verifyRoutedBuild(candidate, previous.buildMetadata);
  }

  // The published 2.0.1 Wizard serves its static index for both unknown paths.
  // Compare the routed bytes to the running predecessor's own index.
  const index = '/usr/share/nginx/html/index.html';
  const digest = await candidate.inner(['exec', 'system_wizard_1', 'sha256sum', index]);
  const match = /^([a-f0-9]{64})\s+\/usr\/share\/nginx\/html\/index\.html$/.exec(digest.trim());
  if (!match) throw Error('historical-wizard-index-required');
  for (const route of ['/controller-runtime.json', '/wizard-build.json']) {
    const response = await wizardRequest(candidate, route);
    if (response.status !== 200 || createHash('sha256').update(response.body).digest('hex') !== match[1]) {
      throw Error('historical-wizard-route-mismatch');
    }
  }
  return { indexSha256: match[1] };
}

function receipt(candidate, observations) {
  const { spec, id } = candidate;
  const safe = readRoutedMetadataEvidence({
    format: 'system-routed-metadata-v1', runId: id,
    sourceRevision: spec.sourceRevision, sourceTree: spec.sourceTree, sourceLayout: spec.sourceLayout,
    wizardSourceTree: spec.wizardSourceTree, ...spec.ciIdentity, observations,
  });
  if (!safe) throw Error('routed-runtime-metadata-evidence-invalid');
  return safe;
}

async function selectedPair(candidate) {
  const pair = await candidate.inner(['container', 'inspect', '--format', '{{.Image}}', 'system_bootstrapper_1', 'system_wizard_1'],
    { timeout: 30000, boundedTransport: true });
  return pair.split('\n');
}

async function verifyOriginal(candidate) {
  const metadata = await verifyRoutedBuild(candidate);
  if (candidate.spec.fullAcceptance !== true || candidate.spec.restore ||
    !guidedPublicUpgradeRoute(metadata.controllerVersion)) return;
  const [controllerImageId, wizardImageId, extra] = await selectedPair(candidate);
  if (extra !== undefined || controllerImageId !== candidate.spec.images.candidate.id ||
    wizardImageId !== candidate.spec.images.wizard.id) throw Error('routed-runtime-metadata-evidence-invalid');
  candidate.evidence = { ...candidate.evidence, routedMetadata: receipt(candidate, [{ phase: 'original',
    sourceRevision: candidate.spec.sourceRevision, controllerImageId, wizardImageId, ...metadata }]) };
}

module.exports = { verifyRoutedBuild, verifyPredecessorRoutes, verifyOriginal, selectedPair, receipt, routedBuildStage };
