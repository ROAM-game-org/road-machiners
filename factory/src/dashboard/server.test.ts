import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DashboardServer } from './server';
import type { SnapshotCollector, Snapshot } from './snapshot';

const servers: DashboardServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
async function startServer(options: { refreshMs?: number; padding?: string; socket?: string; noHome?: boolean } = {}) {
  mkdirSync('tmp', { recursive: true });
  const root = mkdtempSync(resolve('tmp/dashboard-http-'));
  dirs.push(root);
  const assets = join(root, 'dist');
  mkdirSync(join(assets, 'assets'), { recursive: true });
  writeFileSync(join(assets, 'index.html'), '<h1>Factory</h1>');
  if (!options.noHome) writeFileSync(join(assets, 'home.html'), '<h1>Home</h1>');
  writeFileSync(join(assets, '.env'), 'PRIVATE');
  writeFileSync(join(assets, 'assets', 'index-abc123.js'), 'console.log(1);');
  writeFileSync(join(assets, 'assets', 'barlow-abc123.woff2'), 'font');
  writeFileSync(join(assets, 'assets', '.hidden.js'), 'PRIVATE');
  writeFileSync(join(assets, 'assets', 'notes.txt'), 'PRIVATE');
  writeFileSync(join(root, 'secret.txt'), 'PRIVATE');
  let refreshes = 0;
  const collector = {
    refreshLocal: async () => { refreshes++; }, refreshGithub: async () => undefined,
    getSnapshot: () => ({ generatedAt: '2026-01-01', operations: { status: 'ok', value: { jobs: [] } }, github: { status: 'unavailable', value: null, at: null }, padding: options.padding }) as unknown as Snapshot,
  } as unknown as SnapshotCollector;
  const server = new DashboardServer(collector, assets, { refreshMs: options.refreshMs ?? 60_000, githubRefreshMs: 60_000 });
  servers.push(server);
  const address = await server.start(options.socket === undefined ? { port: 0, socket: null } : { port: null, socket: options.socket });
  return { url: `http://127.0.0.1:${address}`, getRefreshes: () => refreshes };
}
function getOverSocket(socketPath: string, path: string): Promise<number> {
  return new Promise((done, fail) => {
    request({ socketPath, path }, (response) => { response.resume(); done(response.statusCode ?? 0); }).on('error', fail).end();
  });
}
describe('public dashboard HTTP', () => {
  it('serves the home page at the bare path with the same headers', async () => {
    const { url } = await startServer();
    const page = await fetch(`${url}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Home');
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect((await fetch(`${url}/home.html`)).status).toBe(404);
  });
  it('stops at start and names home.html when the build lacks it', async () => {
    await expect(startServer({ noHome: true })).rejects.toThrow('home.html');
  });
  it('replaces a stale socket file that a crash left behind', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dashboard-sock-'));
    dirs.push(dir);
    const socket = join(dir, 'http.sock');
    writeFileSync(socket, '');
    await startServer({ socket });
    expect(await getOverSocket(socket, '/factory/')).toBe(200);
  });

  it('serves assets and snapshots with restrictive browser headers', async () => {
    const { url } = await startServer();
    const page = await fetch(`${url}/factory/`);
    expect(await page.text()).toContain('Factory');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    const script = await fetch(`${url}/factory/assets/index-abc123.js`);
    expect(script.status).toBe(200);
    expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(await script.text()).toBe('console.log(1);');
    const font = await fetch(`${url}/factory/assets/barlow-abc123.woff2`);
    expect(font.status).toBe(200);
    expect(font.headers.get('content-type')).toBe('font/woff2');
    const chart = await fetch(`${url}/factory/chart.js`);
    expect(chart.status).toBe(200);
    expect(chart.headers.get('content-type')).toContain('javascript');
    const snapshot = await fetch(`${url}/factory/api/snapshot`);
    const data = await snapshot.json() as Snapshot;
    expect(data.operations.value?.jobs).toEqual([]);
    const badge = await fetch(`${url}/factory/api/badges/release`);
    expect(await badge.json()).toMatchObject({ schemaVersion: 1, label: 'next release', isError: true });
    expect((await fetch(`${url}/factory/api/badges/unknown`)).status).toBe(404);
  });
  it('rejects mutations, unknown assets, and traversal without leaking files', async () => {
    const { url } = await startServer();
    expect((await fetch(`${url}/factory/api/snapshot`, { method: 'POST' })).status).toBe(405);
    const paths = ['secret.txt', '%2e%2e%2fsecret.txt', 'assets/%2e%2e/%2e%2e/secret.txt', '.env', 'src/server.ts', 'index.html', 'assets/', 'assets/.hidden.js', 'assets/notes.txt', 'assets/missing-abc123.js'];
    for (const path of paths) {
      const response = await fetch(`${url}/factory/${path}`);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain('PRIVATE');
    }
  });
  it('refuses to start without a built index.html', () => {
    const empty = mkdtempSync(resolve('tmp/dashboard-http-'));
    dirs.push(empty);
    const collector = {} as unknown as SnapshotCollector;
    expect(() => new DashboardServer(collector, empty, { refreshMs: 60_000, githubRefreshMs: 60_000 })).toThrow('npm run build:dashboard');
  });
  it('keeps sending large snapshots after a write reports backpressure', async () => {
    const { url } = await startServer({ refreshMs: 50, padding: 'x'.repeat(128_000) });
    const abort = new AbortController();
    const deadline = setTimeout(() => abort.abort(), 1500);
    try {
      const response = await fetch(`${url}/factory/api/events`, { signal: abort.signal });
      const reader = response.body!.getReader();
      let received = '';
      while (received.split('event: snapshot').length < 3) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error('Dashboard stream closed before its second snapshot');
        received += new TextDecoder().decode(chunk.value);
      }
      expect(received.split('event: snapshot').length - 1).toBeGreaterThanOrEqual(2);
    } finally {
      clearTimeout(deadline);
      abort.abort();
    }
  });
  it('shares collection and gives every new stream a fresh snapshot', async () => {
    const { url, getRefreshes } = await startServer();
    for (let i = 0; i < 2; i++) {
      const abort = new AbortController();
      const response = await fetch(`${url}/factory/api/events`, { signal: abort.signal });
      const reader = response.body!.getReader();
      const chunk = await reader.read();
      expect(new TextDecoder().decode(chunk.value)).toContain('event: snapshot');
      abort.abort();
      await reader.cancel().catch(() => undefined);
    }
    expect(getRefreshes()).toBe(1);
  });
});
