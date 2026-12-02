import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { check, integer, MAX_SEED, MAX_TOOL_BYTES, record } from './contracts.mjs';
import { runIncident } from './controller.mjs';
import { taskDefinition } from './tasks.mjs';

const [taskId, seedString] = process.argv.slice(2);
const root = resolve(process.env.VOICEOPSBENCH_ARTIFACT_ROOT ?? 'results/local', 'runs');
const cancellation = new AbortController();
const reader = createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
const cancel = () => cancellation.abort(new Error('Harness disconnected.'));
process.stdin.once('end', cancel);
process.stdin.once('error', cancel);

try {
  check(/^\d+$/.test(seedString ?? ''), 'invalid_argument', 'Invalid bridge seed.');
  const seed = integer(Number(seedString), 0, MAX_SEED, 'seed');
  const task = taskDefinition(taskId);
  const result = await runIncident({ taskId, seed, root, mode: 'hud_control', signal: cancellation.signal,
    async policy(invoke) {
      send({ type: 'ready', task_id: taskId, prompt: task.public_prompt });
      for await (const line of reader) {
        check(Buffer.byteLength(line) < MAX_TOOL_BYTES + 1024, 'invalid_argument', 'Bridge message too large.');
        const input = JSON.parse(line);
        if (input?.type === 'finish') {
          record(input, ['type']);
          return;
        }
        record(input, ['type', 'request_id', 'name', 'arguments']);
        check(input.type === 'tool', 'invalid_argument', 'Unsupported bridge message.');
        const response = await invoke(input.name, input.arguments, input.request_id);
        send({ type: 'tool', request_id: input.request_id, response });
      }
      cancel();
    },
  });
  send({ type: 'result', run_id: result.manifest.run_id, outcome: result.manifest.outcome, grade: result.manifest.grade });
} catch (error) {
  send({ type: 'error', code: error.code ?? 'bridge_error' });
  process.exitCode = 1;
} finally {
  reader.close();
  process.stdin.destroy();
}

