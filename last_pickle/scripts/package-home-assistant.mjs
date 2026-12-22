import { execFile } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const zip = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(process.argv[2] || join(root, 'dist-package', 'last-pickle-home-assistant.zip'));
await mkdir(dirname(output), { recursive: true });
const staging = await mkdtemp(join(dirname(output), '.last-pickle-package-'));
try {
  const app = join(staging, 'last_pickle');
  await mkdir(join(app, 'scripts'), { recursive: true });
  await mkdir(join(app, 'home-assistant'));
  await Promise.all([
    ...['package.json', 'package-lock.json', 'index.html', 'vite.config.js', 'server.mjs', 'home-assistant.mjs', 'vision.mjs', 'gemini.mjs']
      .map(name => copyFile(join(root, name), join(app, name))),
    ...['src', 'public', 'server'].map(name => cp(join(root, name), join(app, name), { recursive: true })),
    ...['config.yaml', 'Dockerfile', 'DOCS.md', '.dockerignore']
      .map(name => copyFile(join(root, name), join(app, name))),
    copyFile(join(root, 'home-assistant', 'run.mjs'), join(app, 'home-assistant', 'run.mjs')),
    copyFile(join(root, 'scripts', 'download-vision.mjs'), join(app, 'scripts', 'download-vision.mjs')),
  ]);
  const archive = join(staging, 'last-pickle-home-assistant.zip');
  await zip('zip', ['-qr', archive, 'last_pickle'], { cwd: staging });
  await copyFile(archive, output);
  console.log(output);
} finally {
  await rm(staging, { recursive: true, force: true });
}
