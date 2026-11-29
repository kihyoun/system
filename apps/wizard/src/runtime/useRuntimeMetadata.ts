import { useEffect, useState } from 'react';
import { readControllerVersion, readWizardBuildMetadata } from './buildMetadata';

declare const __WIZARD_BUILD_METADATA__: unknown;
const wizard = readWizardBuildMetadata(__WIZARD_BUILD_METADATA__);

export function useRuntimeMetadata() {
  const [controllerVersion, setControllerVersion] = useState<string>();
  useEffect(() => {
    let request: AbortController | undefined;
    const refresh = () => {
      request?.abort();
      const current = new AbortController();
      request = current;
      void fetch('/controller-runtime.json', {
        cache: 'no-store',
        credentials: 'omit',
        mode: 'same-origin',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.any([current.signal, AbortSignal.timeout(5000)]),
      })
        .then(async (response) =>
          response.ok && response.headers.get('content-type')?.startsWith('application/json')
            ? readControllerVersion(await response.json())
            : undefined,
        )
        .then((version) => {
          if (!current.signal.aborted) setControllerVersion(version);
        })
        .catch(() => {
          if (!current.signal.aborted) setControllerVersion(undefined);
        });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };

    refresh();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      request?.abort();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return { controllerVersion, wizard };
}
