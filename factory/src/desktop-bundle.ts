import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { updateState } from './state';
import type { Ctx, DesktopBundle, DesktopChannel, FactoryState } from './types';

const ARCHIVE_FILE = /\.tar\.gz(\.part)?$/;
const CHANNEL_ORDER: DesktopChannel[] = ['main', 'dev'];

export const desktopFolder = (ctx: Ctx, channel: DesktopChannel): string => join(ctx.cfg.home, 'desktop', channel);

export function nextDesktopChannel(state: FactoryState): DesktopChannel | null {
  return CHANNEL_ORDER.find((channel) => {
    const waiting = state.desktopWaiting[channel];
    return waiting !== undefined && waiting.sha !== state.desktopFailed[channel];
  }) ?? null;
}

export function archiveBundle(ctx: Ctx, dist: string, channel: DesktopChannel, sha: string): DesktopBundle {
  const folder = desktopFolder(ctx, channel);
  const archive = join(folder, `${sha}.tar.gz`);
  const partial = `${archive}.part`;
  mkdirSync(folder, { recursive: true });
  execFileSync('tar', ['-czf', partial, '--exclude=*.map', '-C', dist, '.']);
  renameSync(partial, archive);
  for (const name of readdirSync(folder)) if (ARCHIVE_FILE.test(name) && join(folder, name) !== archive) rmSync(join(folder, name), { force: true });
  const bundle = { sha, archive };
  updateState(ctx.statePath, (state) => {
    const { [channel]: _cleared, ...failed } = state.desktopFailed;
    return { ...state, desktopWaiting: { ...state.desktopWaiting, [channel]: bundle }, desktopFailed: failed };
  });
  return bundle;
}
