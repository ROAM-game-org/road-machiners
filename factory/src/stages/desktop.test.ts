import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { EMPTY_STATE, readState, writeState } from '../state';
import type { Ctx, DesktopRelease, WorkflowRun } from '../types';
import { BUNDLE_ASSET, desktopTag, runDesktop } from './desktop';

const SHA = 'c'.repeat(40);
const OLD = 'd'.repeat(40);
const RUN_URL = 'https://github.com/o/r/actions/runs/9';
const ASSETS = { 'ROAM-mac.dmg': 'https://x/mac.dmg', 'ROAM-windows.exe': 'https://x/win.exe', [BUNDLE_ASSET]: 'https://x/bundle' };

type Setup = { ctx: Ctx; calls: string[]; archive: string; uploaded: { name: string; text: string }[]; existing: Set<string>; runs: WorkflowRun[]; assets: Record<string, string> };

function setup(channel: 'main' | 'dev' = 'dev', published?: DesktopRelease): Setup {
  mkdirSync('tmp', { recursive: true });
  const root = mkdtempSync(join('tmp', 'factory-desktop-'));
  const statePath = join(root, 'state.json');
  const folder = join(root, 'desktop', channel);
  mkdirSync(folder, { recursive: true });
  const archive = join(folder, `${SHA}.tar.gz`);
  writeFileSync(archive, 'bundle bytes');
  writeState(statePath, { ...structuredClone(EMPTY_STATE), desktopWaiting: { [channel]: { sha: SHA, archive } }, ...(published ? { desktopPublished: { [channel]: published } } : {}) });
  const s: Setup = { ctx: null as unknown as Ctx, calls: [], archive, uploaded: [], existing: new Set(), runs: [{ done: true, passed: true, url: RUN_URL }], assets: ASSETS };
  const note = (text: string): void => { s.calls.push(text); };
  s.ctx = {
    cfg: { home: root, suitePollSeconds: 0, suiteReadOutageMinutes: 10 },
    statePath,
    now: () => new Date('2026-12-04T10:00:00Z'),
    log: (_stage: string, _issue: number | null, msg: string) => note(`log ${msg}`),
    github: {
      releaseExists: async (tag: string) => s.existing.has(tag),
      deleteRelease: async (tag: string) => note(`delete ${tag}`),
      createDraftRelease: async (tag: string, target: string, title: string) => note(`draft ${tag} ${target} ${title}`),
      uploadReleaseAsset: async (tag: string, path: string) => {
        note(`upload ${tag}`);
        s.uploaded.push({ name: path.split('/').pop() as string, text: readFileSync(path, 'utf8') });
      },
      dispatchWorkflow: async (workflow: string, inputs: Record<string, string>) => { note(`dispatch ${workflow} ${JSON.stringify(inputs)}`); return 9; },
      workflowRun: async () => s.runs.shift() as WorkflowRun,
      publishPrerelease: async (tag: string) => note(`publish ${tag}`),
      releaseAssetUrls: async () => s.assets,
    },
  } as unknown as Ctx;
  return s;
}

const TAG = desktopTag('dev', SHA);
const previous = (tag: string): DesktopRelease => ({ sha: OLD, tag, mac: 'https://old/mac', windows: 'https://old/win', at: '2026-12-01T00:00:00.000Z' });

beforeEach(() => { mkdirSync('tmp', { recursive: true }); });

describe('runDesktop', () => {
  it('builds the tag from the channel and the short sha', () => {
    expect(TAG).toBe('desktop-dev-ccccccc');
  });

  it('hands the bundle to the workflow, publishes, records the links, keeps the previous release and drops the local archive', async () => {
    const old = desktopTag('dev', OLD);
    const s = setup('dev', previous(old));
    s.existing.add(old);
    s.runs = [{ done: false, passed: false, url: RUN_URL }, { done: true, passed: true, url: RUN_URL }];
    await runDesktop(s.ctx);
    expect(s.calls.filter((call) => !call.startsWith('log'))).toEqual([
      `draft ${TAG} ${SHA} ROAM dev desktop ccccccc`,
      `upload ${TAG}`,
      `dispatch desktop.yml ${JSON.stringify({ sha: SHA, channel: 'dev', tag: TAG })}`,
      `publish ${TAG}`,
    ]);
    expect(s.uploaded).toEqual([{ name: 'game-dist.tar.gz', text: 'bundle bytes' }]);
    expect(s.calls.find((call) => call.startsWith('log'))).toContain(RUN_URL);
    const state = readState(s.ctx.statePath);
    expect(state.desktopPublished.dev).toEqual({ sha: SHA, tag: TAG, mac: 'https://x/mac.dmg', windows: 'https://x/win.exe', at: '2026-12-04T10:00:00.000Z' });
    expect(state.desktopWaiting).toEqual({});
    expect(state.desktopFailed).toEqual({});
    expect(state.desktopRetired).toEqual({ dev: old });
    expect(existsSync(s.archive)).toBe(false);
  });

  it('deletes the release retired before the previous one, so links on an open page keep working for one more build', async () => {
    const old = desktopTag('dev', OLD);
    const older = 'desktop-dev-eeeeeee';
    const s = setup('dev', previous(old));
    writeState(s.ctx.statePath, { ...readState(s.ctx.statePath), desktopRetired: { dev: older } });
    s.existing.add(old);
    s.existing.add(older);
    await runDesktop(s.ctx);
    expect(s.calls).toContain(`delete ${older}`);
    expect(s.calls).not.toContain(`delete ${old}`);
    expect(readState(s.ctx.statePath).desktopRetired).toEqual({ dev: old });
  });

  it('deletes a leftover release with the same tag before it creates the draft', async () => {
    const s = setup();
    s.existing.add(TAG);
    await runDesktop(s.ctx);
    expect(s.calls.indexOf(`delete ${TAG}`)).toBeGreaterThanOrEqual(0);
    expect(s.calls.indexOf(`delete ${TAG}`)).toBeLessThan(s.calls.findIndex((call) => call.startsWith('draft')));
  });

  it('keeps a newer waiting bundle of the channel', async () => {
    const s = setup();
    const waiting = readState(s.ctx.statePath).desktopWaiting;
    const newer = { sha: OLD, archive: s.archive.replace(SHA, OLD) };
    s.ctx.github.publishPrerelease = async () => {
      writeState(s.ctx.statePath, { ...readState(s.ctx.statePath), desktopWaiting: { dev: newer } });
    };
    expect(waiting.dev?.sha).toBe(SHA);
    await runDesktop(s.ctx);
    expect(readState(s.ctx.statePath).desktopWaiting).toEqual({ dev: newer });
  });

  it('records the sha as failed and throws with the run URL when the run fails', async () => {
    const s = setup('dev', previous(desktopTag('dev', OLD)));
    s.runs = [{ done: true, passed: false, url: RUN_URL }];
    await expect(runDesktop(s.ctx)).rejects.toThrow(RUN_URL);
    const state = readState(s.ctx.statePath);
    expect(state.desktopFailed).toEqual({ dev: SHA });
    expect(state.desktopPublished.dev?.sha).toBe(OLD);
    expect(state.desktopWaiting.dev?.sha).toBe(SHA);
    expect(s.calls.some((call) => call.startsWith('publish'))).toBe(false);
    expect(existsSync(s.archive)).toBe(true);
  });

  it('throws and records nothing published when an installer is missing from the release', async () => {
    const s = setup();
    s.assets = { 'ROAM-mac.dmg': 'https://x/mac.dmg' };
    await expect(runDesktop(s.ctx)).rejects.toThrow('ROAM-windows.exe');
    const state = readState(s.ctx.statePath);
    expect(state.desktopPublished).toEqual({});
    expect(state.desktopFailed).toEqual({ dev: SHA });
  });

  it('builds main before dev', async () => {
    const s = setup('main');
    const dev = { sha: OLD, archive: s.archive.replace(SHA, OLD) };
    writeState(s.ctx.statePath, { ...readState(s.ctx.statePath), desktopWaiting: { ...readState(s.ctx.statePath).desktopWaiting, dev } });
    await runDesktop(s.ctx);
    expect(s.calls[0]).toContain(desktopTag('main', SHA));
    expect(readState(s.ctx.statePath).desktopWaiting).toEqual({ dev });
  });

  it('throws when no bundle waits', async () => {
    const s = setup();
    writeState(s.ctx.statePath, structuredClone(EMPTY_STATE));
    await expect(runDesktop(s.ctx)).rejects.toThrow('no bundle waiting');
  });
});
