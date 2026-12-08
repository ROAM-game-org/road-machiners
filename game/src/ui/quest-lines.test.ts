import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as LinesModule from './quest-lines';
import { AssetUnreachable } from '../fetch-asset';
import { emptyWorld } from '../sim/testkit';

const { fetchAsset } = vi.hoisted(() => ({ fetchAsset: vi.fn() }));
vi.mock('../fetch-asset', async (original) => ({ ...(await original<object>()), fetchAsset }));

class FakeNode {
  className = '';
  hidden = false;
  get src(): string {
    return this.attrs.src ?? '';
  }
  set src(value: string) {
    this.attrs.src = value;
  }
  style: Record<string, string> = {};
  attrs: Record<string, string> = {};
  children: unknown[] = [];
  constructor(readonly tag: string) {}
  setAttribute(name: string, value: string) {
    this.attrs[name] = value;
  }
  removeAttribute(name: string) {
    delete this.attrs[name];
  }
  addEventListener() {}
  append(...children: unknown[]) {
    this.children.push(...children);
  }
  prepend(...children: unknown[]) {
    this.children.unshift(...children);
  }
}

let lines: typeof LinesModule;

function drawnArt(): FakeNode {
  const drawn = lines.drawLines(emptyWorld(), [{ text: 'Dust.', tags: ['img:arrival_dream'] }], 0, { inlineArt: true, offers: false, reveal: 'all' });
  return drawn.nodes.find((n) => (n as unknown as FakeNode).tag === 'img') as unknown as FakeNode;
}

beforeEach(async () => {
  vi.resetModules();
  fetchAsset.mockReset();
  let n = 0;
  vi.stubGlobal('URL', Object.assign(function URL() {}, { createObjectURL: () => `blob:${++n}` }));
  vi.stubGlobal('document', {
    createElement: (tag: string) => new FakeNode(tag),
    createTextNode: (data: string) => Object.assign(new FakeNode('#text'), { data }),
  });
  lines = await import('./quest-lines');
});
afterEach(() => vi.unstubAllGlobals());

describe('quest inline art', () => {
  it('draws the arrived picture after asking the picture store', async () => {
    fetchAsset.mockResolvedValue(new ArrayBuffer(4));
    const img = drawnArt();
    expect(img.src).toBe('');
    await vi.waitFor(() => expect(img.src).toMatch(/^blob:/));
  });

  it('draws the stored copy at once on the next draw', async () => {
    fetchAsset.mockResolvedValue(new ArrayBuffer(4));
    const first = drawnArt();
    await vi.waitFor(() => expect(first.src).toMatch(/^blob:/));
    expect(drawnArt().src).toBe(first.src);
    expect(fetchAsset).toHaveBeenCalledTimes(1);
  });

  it('hides an unreachable picture and asks again on the next draw', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fetchAsset.mockRejectedValue(new AssetUnreachable('Quest art', 'x', 4, 'gone'));
    const img = drawnArt();
    await vi.waitFor(() => expect(img.hidden).toBe(true));
    drawnArt();
    await vi.waitFor(() => expect(fetchAsset).toHaveBeenCalledTimes(2));
    warn.mockRestore();
  });
});
