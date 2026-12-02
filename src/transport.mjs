import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ContractError } from './contracts.mjs';

export function targetProcess(databasePath) {
  // Do not inherit provider credentials or operator configuration into the child.
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  const child = fork(fileURLToPath(new URL('./target.mjs', import.meta.url)), [databasePath], {
    env, execArgv: ['--max-old-space-size=96'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const requests = new Map();
  let sequence = 0;
  let closed = false;
  const finished = new Promise((resolve) => {
    child.once('exit', resolve);
    child.once('error', resolve);
  });
  function rejectPending(error) {
    for (const fail of requests.values()) fail(error);
  }
  child.on('error', (error) => rejectPending(new ContractError('target_error', error.message)));
  child.on('exit', (code, signal) => {
    rejectPending(new ContractError('target_error', `Target exited (${code ?? signal}).`));
  });
  return {
    call(op, args, signal) {
      if (closed || signal?.aborted) return Promise.reject(signal?.reason ?? new Error('Target closed.'));
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        function fail(error) {
          cleanup();
          reject(error);
        }
        function onMessage(response) {
          if (response.id !== id) return;
          cleanup();
          if (response.error) reject(new ContractError(response.error.code, response.error.message));
          else resolve(response.value);
        }
        function onAbort() { fail(signal.reason); }
        function cleanup() {
          clearTimeout(timer);
          child.off('message', onMessage);
          signal?.removeEventListener('abort', onAbort);
          requests.delete(id);
        }
        const timer = setTimeout(() => fail(new ContractError('target_error', 'Target operation timed out.')), 10_000);
        requests.set(id, fail);
        child.on('message', onMessage);
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
          child.send({ id, op, args }, (error) => {
            if (error && requests.has(id)) fail(new ContractError('target_error', error.message));
          });
        } catch (error) {
          fail(new ContractError('target_error', error.message));
        }
      });
    },
    async close() {
      if (!closed) {
        closed = true;
        rejectPending(new ContractError('target_error', 'Target is shutting down.'));
        if (child.connected) child.disconnect();
      }
      const timeout = setTimeout(() => child.kill(), 1000);
      try { await finished; } finally { clearTimeout(timeout); }
    },
  };
}

