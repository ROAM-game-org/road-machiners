import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { archiveBundle, nextDesktopChannel } from './desktop-bundle';
import { EMPTY_STATE, readState, writeState } from './state';
import type { Ctx, FactoryState } from './types';

const SHA = 'a'.repeat(40);
const NEWER = 'b'.repeat(40);

function setup(): { ctx: Ctx; dist: string; home: string } {
  mkdirSync('tmp', { recursive: true });
  const root = mkdtempSync(join('tmp', 'factory-desktop-bundle-'));
  const dist = join(root, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), 'game');
  writeFileSync(join(dist, 'assets', 'main.js'), 'code');
  writeFileSync(join(dist, 'assets', 'main.js.map'), '{}');
  const statePath = join(root, 'state.json');
  writeState(statePath, structuredClone(EMPTY_STATE));
  return { ctx: { cfg: { home: root }, statePath } as unknown as Ctx, dist, home: root };
}

const listing = (archive: string): string[] => execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).split('\n').filter((line) => line !== '').sort();

describe('archiveBundle', () => {
  it('writes the archive without map files and records the channel as waiting', () => {
    const { ctx, dist, home } = setup();
    const bundle = archiveBundle(ctx, dist, 'dev', SHA);
    expect(bundle).toEqual({ sha: SHA, archive: join(home, 'desktop', 'dev', `${SHA}.tar.gz`) });
    expect(listing(bundle.archive)).toEqual(['./', './assets/', './assets/main.js', './index.html']);
    expect(readState(ctx.statePath).desktopWaiting).toEqual({ dev: bundle });
  });

  it('replaces the older archive of the channel and clears its failure', () => {
    const { ctx, dist } = setup();
    const first = archiveBundle(ctx, dist, 'main', SHA);
    archiveBundle(ctx, dist, 'dev', SHA);
    writeFileSync(`${first.archive}.part`, 'torn');
    const failed: FactoryState = { ...readState(ctx.statePath), desktopFailed: { main: SHA, dev: SHA } };
    writeState(ctx.statePath, failed);
    const second = archiveBundle(ctx, dist, 'main', NEWER);
    expect(existsSync(first.archive)).toBe(false);
    expect(existsSync(`${first.archive}.part`)).toBe(false);
    expect(existsSync(second.archive)).toBe(true);
    const state = readState(ctx.statePath);
    expect(state.desktopWaiting.main).toEqual(second);
    expect(state.desktopFailed).toEqual({ dev: SHA });
  });

  it('throws when the bundle folder is missing', () => {
    const { ctx, home } = setup();
    expect(() => archiveBundle(ctx, join(home, 'nope'), 'dev', SHA)).toThrow();
    expect(readState(ctx.statePath).desktopWaiting).toEqual({});
  });
});

describe('nextDesktopChannel', () => {
  const bundle = (sha: string) => ({ sha, archive: `/x/${sha}.tar.gz` });
  const state = (over: Partial<FactoryState>): FactoryState => ({ ...structuredClone(EMPTY_STATE), ...over });

  it('returns null with nothing waiting', () => {
    expect(nextDesktopChannel(state({}))).toBeNull();
  });

  it('picks main before dev', () => {
    expect(nextDesktopChannel(state({ desktopWaiting: { dev: bundle(SHA), main: bundle(SHA) } }))).toBe('main');
  });

  it('skips a channel whose waiting sha already failed and takes the other', () => {
    expect(nextDesktopChannel(state({ desktopWaiting: { dev: bundle(SHA), main: bundle(SHA) }, desktopFailed: { main: SHA } }))).toBe('dev');
    expect(nextDesktopChannel(state({ desktopWaiting: { main: bundle(SHA) }, desktopFailed: { main: SHA } }))).toBeNull();
  });

  it('takes a newer sha on a channel that failed an older one', () => {
    expect(nextDesktopChannel(state({ desktopWaiting: { main: bundle(NEWER) }, desktopFailed: { main: SHA } }))).toBe('main');
  });
});
