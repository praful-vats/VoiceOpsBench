import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

for (const directory of ['src', 'scripts', 'test', 'frontend']) {
  for (const name of readdirSync(directory, { recursive: true })) {
    if (!/\.(?:mjs|js)$/.test(name)) continue;
    const file = `${directory}/${name}`;
    const check = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
    if (check.error) throw check.error;
    if (check.status !== 0) process.exit(check.status ?? 1);
  }
}
console.log('JavaScript syntax checks passed.');
