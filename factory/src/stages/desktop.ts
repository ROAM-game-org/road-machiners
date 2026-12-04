import { linkSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { desktopFolder, nextDesktopChannel } from '../desktop-bundle';
import { readState, updateState } from '../state';
import type { Ctx, DesktopBundle, DesktopChannel, DesktopRelease } from '../types';
import { pollPause, throughOutage } from './remote-suite';

export const DESKTOP_WORKFLOW = 'desktop.yml';
export const BUNDLE_ASSET = 'game-dist.tar.gz';
export const MAC_ASSET = 'ROAM-mac.dmg';
export const WINDOWS_ASSET = 'ROAM-windows.exe';
const SHORT_SHA = 7;

const AT = { stage: 'desktop' as const, issue: null };

export const desktopTag = (channel: DesktopChannel, sha: string): string => `desktop-${channel}-${sha.slice(0, SHORT_SHA)}`;

export async function runDesktop(ctx: Ctx): Promise<void> {
  const state = readState(ctx.statePath);
  const channel = nextDesktopChannel(state);
  const bundle = channel === null ? undefined : state.desktopWaiting[channel];
  if (channel === null || bundle === undefined) throw new Error('The desktop job started with no bundle waiting for a desktop build.');
  try {
    await buildInstallers(ctx, channel, bundle, state.desktopPublished[channel]);
  } catch (error) {
    updateState(ctx.statePath, (current) => ({ ...current, desktopFailed: { ...current.desktopFailed, [channel]: bundle.sha } }));
    throw error;
  }
}

async function buildInstallers(ctx: Ctx, channel: DesktopChannel, bundle: DesktopBundle, previous: DesktopRelease | undefined): Promise<void> {
  const tag = desktopTag(channel, bundle.sha);
  await deleteIfThere(ctx, tag);
  await ctx.github.createDraftRelease(tag, bundle.sha, `ROAM ${channel} desktop ${bundle.sha.slice(0, SHORT_SHA)}`);
  await uploadBundle(ctx, channel, bundle, tag);
  const id = await ctx.github.dispatchWorkflow(DESKTOP_WORKFLOW, { sha: bundle.sha, channel, tag });
  const run = await finishedRun(ctx, id);
  if (!run.passed) throw new Error(`The desktop build of ${channel} ${bundle.sha} failed on GitHub Actions: ${run.url}`);
  await ctx.github.publishPrerelease(tag);
  const release = await publishedRelease(ctx, channel, bundle, tag, run.url);
  await retirePrevious(ctx, channel, release, previous);
  rmSync(bundle.archive, { force: true });
}

async function retirePrevious(ctx: Ctx, channel: DesktopChannel, release: DesktopRelease, previous: DesktopRelease | undefined): Promise<void> {
  const retired = readState(ctx.statePath).desktopRetired[channel];
  const replaced = previous === undefined || previous.tag === release.tag ? retired : previous.tag;
  recordPublished(ctx, channel, release, replaced);
  if (retired !== undefined && retired !== replaced && retired !== release.tag) await deleteIfThere(ctx, retired);
}

async function deleteIfThere(ctx: Ctx, tag: string): Promise<void> {
  if (await ctx.github.releaseExists(tag)) await ctx.github.deleteRelease(tag);
}

async function publishedRelease(ctx: Ctx, channel: DesktopChannel, bundle: DesktopBundle, tag: string, runUrl: string): Promise<DesktopRelease> {
  const urls = await ctx.github.releaseAssetUrls(tag);
  const mac = urls[MAC_ASSET];
  const windows = urls[WINDOWS_ASSET];
  if (mac === undefined || windows === undefined) throw new Error(`The desktop release ${tag} of ${channel} lacks ${[MAC_ASSET, WINDOWS_ASSET].filter((name) => urls[name] === undefined).join(' and ')}: ${runUrl}`);
  return { sha: bundle.sha, tag, mac, windows, at: ctx.now().toISOString() };
}

function recordPublished(ctx: Ctx, channel: DesktopChannel, release: DesktopRelease, retired: string | undefined): void {
  updateState(ctx.statePath, (state) => {
    const { [channel]: waiting, ...others } = state.desktopWaiting;
    const { [channel]: _dropped, ...otherRetired } = state.desktopRetired;
    const desktopRetired = retired === undefined ? otherRetired : { ...otherRetired, [channel]: retired };
    return { ...state, desktopPublished: { ...state.desktopPublished, [channel]: release }, desktopRetired, desktopWaiting: waiting?.sha === release.sha ? others : state.desktopWaiting };
  });
}

async function uploadBundle(ctx: Ctx, channel: DesktopChannel, bundle: DesktopBundle, tag: string): Promise<void> {
  const staging = mkdtempSync(join(desktopFolder(ctx, channel), 'upload-'));
  try {
    const named = join(staging, BUNDLE_ASSET);
    linkSync(bundle.archive, named);
    await ctx.github.uploadReleaseAsset(tag, named);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

async function finishedRun(ctx: Ctx, id: number): Promise<{ passed: boolean; url: string }> {
  for (let read = 0; ; read++) {
    const run = await throughOutage(ctx, AT, `reading run ${id}`, () => ctx.github.workflowRun(id));
    if (read === 0) ctx.log(AT.stage, AT.issue, `the desktop build runs on GitHub Actions: ${run.url}`);
    if (run.done) return run;
    await pollPause(ctx);
  }
}
