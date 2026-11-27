'use strict';

const { createHash } = require('node:crypto');
const { verifyWizardBuildOutput } = require('../../apps/bootstrapper/dist/common/runtime/buildMetadata');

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

async function verifyRoutedBuild(candidate) {
  const expected = candidate.spec.buildMetadata;
  if (!expected?.controller || !expected.wizard) throw Error('candidate-build-metadata-required');
  const controller = await wizardRequest(candidate, '/controller-runtime.json');
  const version = jsonResponse(controller, 'routed-controller-version-mismatch');
  if (!version || Object.keys(version).length !== 1 || version.version !== expected.controller.version) {
    throw Error('routed-controller-version-mismatch');
  }
  const wizard = await wizardRequest(candidate, '/wizard-build.json');
  verifyWizardBuildOutput(jsonResponse(wizard, 'routed-wizard-build-metadata-unavailable'), expected.wizard);
}

// The published 2.0.1 Wizard serves its static index for both unknown paths.
// Match the running predecessor's image bytes so a stale successor response fails.
async function verifyPredecessorRoutes(candidate) {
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
}

module.exports = { verifyRoutedBuild, verifyPredecessorRoutes };
