import { copyFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const frontend = new URL('../frontend/', import.meta.url);
const dist = resolve('dist');
const assets = join(dist, 'assets');
let origin = process.env.LINE_TEST_BACKEND_ORIGIN?.trim() || '';

if (origin) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('LINE_TEST_BACKEND_ORIGIN must be an HTTPS origin, such as https://api.example.com');
  }
  origin = url.origin;
}

await mkdir(assets, { recursive: true });
for (const file of await readdir(frontend, { withFileTypes: true })) {
  if (file.isFile() && /\.(js|css)$/.test(file.name) && file.name !== 'deployment.js') {
    await copyFile(new URL(file.name, frontend), join(assets, file.name));
  }
}
await Promise.all([
  copyFile(new URL('live.html', frontend), join(dist, 'index.html')),
  copyFile(new URL('live.html', frontend), join(dist, 'live.html')),
  copyFile(new URL('index.html', frontend), join(dist, 'benchmarks.html')),
  writeFile(join(assets, 'deployment.js'), 'export const backendOrigin = ' + JSON.stringify(origin) + ';\n'),
]);

console.log('Pages frontend built in dist using ' + (origin || 'the page origin'));
