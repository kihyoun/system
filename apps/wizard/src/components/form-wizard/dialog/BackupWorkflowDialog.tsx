import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
} from '@mui/material';
import { saveAs } from 'file-saver';
import { useTranslation } from 'react-i18next';
import { backupText } from '../../../i18n/backupWorkflow';

interface BackupStatus {
  id: string;
  state: 'working' | 'ready' | 'partial' | 'failed' | 'interrupted';
  phase?: string;
  elapsedMs?: number;
  pairAvailability?: 'available' | 'expired';
  retentionError?: string;
  seed?: { generation?: string; location?: string; manifest?: string; manifestSha256?: string };
  configuration: { status: string; sha256?: string };
  error?: string;
}

interface Props {
  sync: {
    diagnosticRequest(route: string, body?: object): Promise<any>;
    downloadBackup(id: string): Promise<Blob>;
  };
  onClose(): void;
}

/** The connector owns authentication; only this server-produced ZIP is saved. */
export default function BackupWorkflowDialog({ sync, onClose }: Props) {
  const { i18n } = useTranslation();
  const text = (key: string) => backupText(i18n.resolvedLanguage || i18n.language || 'en', key);
  const [result, setResult] = useState<BackupStatus>();
  const [discovering, setDiscovering] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [downloaded, setDownloaded] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let observing = true;
    setDiscovering(true);
    sync
      .diagnosticRequest('/backup/latest')
      .then((response) => {
        if (observing) setResult(response.operation ?? undefined);
      })
      .catch(() => {
        if (observing) setError('statusUnavailable');
      })
      .finally(() => {
        if (observing) setDiscovering(false);
      });
    return () => {
      observing = false;
    };
  }, [sync]);

  const workingId = result?.state === 'working' ? result.id : undefined;
  useEffect(() => {
    if (!workingId) return;
    let observing = true;
    let next: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const status = await sync.diagnosticRequest('/backup/' + workingId);
        if (observing) {
          setResult((current) =>
            current?.id === workingId && current.state === 'working' ? status : current,
          );
          setError('');
        }
      } catch {
        if (observing) setError('statusUnavailable');
      } finally {
        if (observing) next = setTimeout(refresh, 2000);
      }
    };
    next = setTimeout(refresh, 2000);
    return () => {
      observing = false;
      clearTimeout(next);
    };
  }, [sync, workingId]);

  const request = async (start: boolean) => {
    if (!start && !result) return;
    setBusy(true);
    setError('');
    try {
      const status = await sync.diagnosticRequest(
        start ? '/command/backup' : '/backup/' + result!.id,
        start ? {} : undefined,
      );
      setResult((current) =>
        !start && current?.state !== 'working' && status.state === 'working' ? current : status,
      );
      if (start) {
        setDownloaded(false);
        setSaved(false);
      }
    } catch {
      setError(start ? 'startFailed' : 'statusUnavailable');
    } finally {
      setBusy(false);
    }
  };
  const download = async () => {
    if (!result) return;
    setBusy(true);
    setError('');
    setDownloaded(false);
    setSaved(false);
    try {
      const blob: Blob = await sync.downloadBackup(result.id);
      if (!blob.size) throw Error('empty-download');
      if (globalThis.crypto?.subtle) {
        const hash = Array.from(
          new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())),
        )
          .map((value) => value.toString(16).padStart(2, '0'))
          .join('');
        if (hash !== result.configuration.sha256) throw Error('download-checksum-mismatch');
      }
      saveAs(blob, 'bootstrapper.zip');
      setDownloaded(true);
    } catch {
      setError('downloadFailed');
    } finally {
      setBusy(false);
    }
  };
  const working = result?.state === 'working';
  const expired = result?.pairAvailability === 'expired';
  const disabled = busy || discovering;
  return (
    <Dialog open onClose={onClose} aria-labelledby="backup-workflow-title">
      <DialogTitle id="backup-workflow-title">{text('title')}</DialogTitle>
      <DialogContent>
        <DialogContentText>{text('introduction')}</DialogContentText>
        {result && (
          <Alert
            severity={
              saved
                ? 'success'
                : ['failed', 'partial', 'interrupted'].includes(result.state)
                  ? 'warning'
                  : 'info'
            }
          >
            {text(
              expired
                ? saved
                  ? 'archivedSaved'
                  : 'expired'
                : saved
                  ? result.state === 'ready'
                    ? 'complete'
                    : 'archiveSaved'
                  : result.state,
            )}
            {result.phase && <p>{text(result.phase)}</p>}
            {result.elapsedMs !== undefined && (
              <p>
                {text('elapsed')} {Math.floor(result.elapsedMs / 1000)} s
              </p>
            )}
          </Alert>
        )}
        {result && (
          <p>
            {text('operation')} <code>{result.id}</code>
          </p>
        )}
        {result?.seed && (
          <p>
            {text('seed')}{' '}
            <code>
              {result.seed.generation ?? result.seed.manifest?.replace(/\/manifest\.json$/, '')}
            </code>
          </p>
        )}
        {result?.seed?.location && !expired && (
          <p>
            <code>{result.seed.location}</code>
          </p>
        )}
        {result?.seed?.manifestSha256 && (
          <p>
            {text('manifestChecksum')} <code>{result.seed.manifestSha256}</code>
          </p>
        )}
        {result?.configuration?.sha256 && (
          <p>
            {text('checksum')} <code>{result.configuration.sha256}</code>
          </p>
        )}
        {result?.retentionError && <Alert severity="warning">{text('retentionIncomplete')}</Alert>}
        {result?.error && <p role="status">{result.error}</p>}
        {result?.state === 'ready' && !expired && <p>{text('detach')}</p>}
        {error && <Alert severity="error">{text(error)}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{text('close')}</Button>
        {result && (
          <Button disabled={disabled} onClick={() => request(false)}>
            {text('refresh')}
          </Button>
        )}
        {!working && result?.configuration.status === 'ready' && (
          <Button disabled={disabled} onClick={download}>
            {text('download')}
          </Button>
        )}
        {downloaded && !saved && (
          <Button disabled={disabled} onClick={() => setSaved(true)}>
            {text('saved')}
          </Button>
        )}
        {!working && result?.state !== 'interrupted' && (
          <Button disabled={disabled} onClick={() => request(true)}>
            {text('start')}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
