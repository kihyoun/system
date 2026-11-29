export const cleanupScopes = [
  'containers',
  'build-cache',
  'runner-cache',
  'networks',
  'volumes',
  'images',
  'files',
  'artifacts',
  'registry',
] as const;

export type CleanupScope = (typeof cleanupScopes)[number];
export type CleanupPhase = 'manual' | 'pre' | 'post';
export type CleanupJobState = 'active' | 'terminal' | 'unknown';

export interface CleanupResource {
  scope: CleanupScope;
  id: string;
  name: string;
  projectId: string;
  jobId?: string;
  createdAt?: string;
  estimatedBytes?: number;
  protectedReason?: string;
}

export interface CleanupContext {
  root: string;
  env: NodeJS.ProcessEnv;
  projectId: string;
  jobId?: string;
  phase: CleanupPhase;
  retentionHours: number;
  now: number;
  requireCompleteRemote?: boolean;
  signal?: AbortSignal;
}

export interface CleanupBackend {
  inventory(context: CleanupContext, scopes?: readonly CleanupScope[]): Promise<CleanupResource[]>;
  remove(resource: CleanupResource, context: CleanupContext): Promise<void>;
}
