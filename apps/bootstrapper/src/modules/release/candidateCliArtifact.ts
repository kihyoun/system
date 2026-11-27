import fs from 'node:fs';
import path from 'node:path';
import { acceptedCliArtifact } from './githubCliArtifact';
import { requirePublication } from './githubTransport';
import { readNpmReceipt } from './npmIdentity';

function readArtifact(file: string, limit: number): Buffer {
  const stat = fs.lstatSync(file);
  requirePublication(
    stat.isFile() && stat.size > 0 && stat.size <= limit && fs.realpathSync(file) === file,
    'Expected a regular, bounded same-pipeline CLI artifact.',
  );
  return fs.readFileSync(file);
}

export function candidateCliArtifact(
  root: string,
  source: { sourceRevision: string; sourceTree: string },
  version: string,
  ci: { pipelineId: number; candidateJobId: number },
) {
  const directory = path.join(root, 'test-results/npm-package');
  const receipt = readNpmReceipt(
    JSON.parse(readArtifact(path.join(directory, 'receipt.json'), 16384).toString('utf8')),
  );
  requirePublication(
    receipt.packageJobId !== ci.candidateJobId,
    'Expected the separate CLI package job.',
  );
  const archive = path.join(directory, receipt.filename);
  acceptedCliArtifact(receipt, readArtifact(archive, 128 * 1024 ** 2), {
    version,
    sourceRevision: source.sourceRevision,
    sourceTree: source.sourceTree,
    pipelineId: ci.pipelineId,
    packageJobId: receipt.packageJobId,
  });
  return { archive, receipt };
}
