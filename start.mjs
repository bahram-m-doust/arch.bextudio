// Starts the API and the web app together: `node start.mjs` (or `npm start`).
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`Node.js 22.18 or newer is required (this is ${process.versions.node}). It runs the TypeScript files directly.`);
  process.exit(1);
}
const children = [
  spawn(process.execPath, ['src/main.ts'], { cwd: resolve(root, 'backend'), stdio: 'inherit' }),
  spawn(process.execPath, ['server.ts'], { cwd: resolve(root, 'frontend'), stdio: 'inherit' }),
];
const stop = () => children.forEach((child) => child.kill());
for (const child of children) child.on('exit', (code) => { if (code) { stop(); process.exitCode = code; } });
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
