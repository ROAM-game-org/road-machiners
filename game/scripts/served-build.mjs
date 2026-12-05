import { execFileSync, spawn } from 'node:child_process';
import net from 'node:net';

const VITE = ['node_modules/vite/bin/vite.js'];
const BUILD_TIMEOUT_MS = 300000;
const SERVER_TIMEOUT_MS = 30000;
const SERVER_POLL_MS = 250;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function buildGame(outDir, extraArgs = []) {
  execFileSync(process.execPath, [...VITE, 'build', '--outDir', outDir, '--emptyOutDir', ...extraArgs], { stdio: 'inherit', timeout: BUILD_TIMEOUT_MS });
  return outDir;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function reachable(url) {
  try {
    return (await fetch(url)).ok;
  } catch {
    return false;
  }
}

async function waitForServer(url, child) {
  const deadline = Date.now() + SERVER_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`vite preview exited with code ${child.exitCode}`);
    if (await reachable(url)) return;
    await sleep(SERVER_POLL_MS);
  }
  throw new Error(`vite preview did not answer at ${url} in ${SERVER_TIMEOUT_MS / 1000} s`);
}

export async function startPreview(outDir, { stdio = 'inherit' } = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, [...VITE, 'preview', '--outDir', outDir, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { stdio });
  const stop = () => child.kill();
  process.on('exit', stop);
  const url = `http://127.0.0.1:${port}/`;
  try {
    await waitForServer(url, child);
  } catch (error) {
    stop();
    throw error;
  }
  return { url, stop };
}
