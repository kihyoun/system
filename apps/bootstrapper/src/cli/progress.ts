type OperationState = 'working' | 'completed' | 'failed' | 'interrupted';

/** Render observations without taking ownership of the underlying operation. */
export function operationProgress(
  operation: string,
  json: boolean,
  write = (text: string) => (json ? process.stdout : process.stderr).write(text),
) {
  const started = performance.now();
  let phase = 'preflight';
  let state: OperationState = 'working';
  const publish = (result?: unknown) => {
    const elapsedMs = Math.floor(performance.now() - started);
    const row = {
      format: 'system-operation-progress-v1',
      operation,
      state,
      phase,
      elapsedMs,
      ...(result === undefined ? {} : { result }),
    };
    write(
      json
        ? JSON.stringify(row) + '\n'
        : `${operation} | ${state} | ${phase.replaceAll('-', ' ')} | ${Math.floor(elapsedMs / 1000)}s elapsed\n`,
    );
  };
  const timer = setInterval(() => {
    if (state === 'working') {
      publish();
    }
  }, 10000);
  timer.unref();
  return {
    report(next: string, nextState: OperationState = 'working', result?: unknown) {
      phase = next;
      state = nextState;
      publish(result);
    },
    fail() {
      if (state === 'working') {
        state = 'failed';
        publish();
      }
    },
    close() {
      clearInterval(timer);
    },
  };
}
