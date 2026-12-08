import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StoreModule from './picture-store';
import { AssetStatusError, AssetUnreachable } from '../fetch-asset';

const { fetchAsset } = vi.hoisted(() => ({ fetchAsset: vi.fn() }));
vi.mock('../fetch-asset', async (original) => {
  const actual: object = await original();
  return { ...actual, fetchAsset };
});

let store: typeof StoreModule;

function pending() {
  const calls: Array<{ url: string; arrive: () => void }> = [];
  fetchAsset.mockImplementation(
    (_label: string, url: string) =>
      new Promise<ArrayBuffer>((resolve) => calls.push({ url, arrive: () => resolve(new ArrayBuffer(4)) })),
  );
  return calls;
}

beforeEach(async () => {
  vi.resetModules();
  fetchAsset.mockReset();
  let n = 0;
  vi.stubGlobal('URL', { createObjectURL: () => `blob:${++n}` });
  store = await import('./picture-store');
});
afterEach(() => vi.unstubAllGlobals());

describe('picture store', () => {
  it('fetches a path once for two asks and gives both the same URL', async () => {
    const calls = pending();
    const first = store.askPicture('Quest art', 'quest-art/a.webp');
    const second = store.askPicture('Quest art', 'quest-art/a.webp');
    expect(store.pictureUrl('quest-art/a.webp')).toBeNull();
    calls[0]!.arrive();
    expect(await first).toBe(await second);
    expect(fetchAsset).toHaveBeenCalledTimes(1);
    expect(store.pictureUrl('quest-art/a.webp')).toBe(await first);
  });

  it('forgets a failed download, warns once and fetches again on the next ask', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fetchAsset.mockRejectedValueOnce(new AssetUnreachable('Quest art', 'x', 4, 'gone'));
    expect(await store.askPicture('Quest art', 'quest-art/a.webp')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(store.pictureUrl('quest-art/a.webp')).toBeNull();
    fetchAsset.mockResolvedValueOnce(new ArrayBuffer(4));
    expect(await store.askPicture('Quest art', 'quest-art/a.webp')).toMatch(/^blob:/);
    expect(fetchAsset).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('draws around a missing picture, warns once and asks again next time', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fetchAsset.mockRejectedValueOnce(new AssetStatusError('Quest art x failed to load: HTTP 404', 404));
    expect(await store.askPicture('Quest art', 'quest-art/a.webp')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(store.pictureUrl('quest-art/a.webp')).toBeNull();
    fetchAsset.mockResolvedValueOnce(new ArrayBuffer(4));
    expect(await store.askPicture('Quest art', 'quest-art/a.webp')).toMatch(/^blob:/);
    expect(fetchAsset).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('keeps preloading past a missing picture', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fetchAsset.mockRejectedValueOnce(new AssetStatusError('gone', 404));
    fetchAsset.mockResolvedValueOnce(new ArrayBuffer(4));
    await store.preloadPictures('Quest art', ['p/1', 'p/2']);
    expect(store.pictureUrl('p/1')).toBeNull();
    expect(store.pictureUrl('p/2')).toMatch(/^blob:/);
    warn.mockRestore();
  });

  it('still rejects on an error that is not a missing asset', async () => {
    fetchAsset.mockRejectedValueOnce(new Error('bad blob'));
    await expect(store.askPicture('Quest art', 'p/1')).rejects.toThrow('bad blob');
  });

  it('preloads one picture at a time, in list order', async () => {
    const calls = pending();
    const done = store.preloadPictures('Quest art', ['p/1', 'p/2', 'p/3']);
    for (const url of ['p/1', 'p/2', 'p/3']) {
      await vi.waitFor(() => expect(calls).toHaveLength(['p/1', 'p/2', 'p/3'].indexOf(url) + 1));
      expect(calls.at(-1)!.url).toContain(url);
      calls.at(-1)!.arrive();
    }
    await done;
    expect(fetchAsset).toHaveBeenCalledTimes(3);
  });

  it('starts a later picture at once when asked, and the preload does not fetch it again', async () => {
    const calls = pending();
    const done = store.preloadPictures('Quest art', ['p/1', 'p/2']);
    const early = store.askPicture('Quest art', 'p/2');
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    calls[1]!.arrive();
    await early;
    calls[0]!.arrive();
    await done;
    expect(fetchAsset).toHaveBeenCalledTimes(2);
  });
});

describe('warmPicture', () => {
  class FakeImage {
    static made: FakeImage[] = [];
    static decode: () => Promise<void> = () => Promise.resolve();
    src = '';
    constructor() {
      FakeImage.made.push(this);
    }
    decode() {
      return FakeImage.decode();
    }
  }
  const close = vi.fn();

  beforeEach(() => {
    FakeImage.made = [];
    FakeImage.decode = () => Promise.resolve();
    close.mockReset();
    vi.stubGlobal('Image', FakeImage);
    vi.stubGlobal('createImageBitmap', () => Promise.resolve({ close }));
  });

  it('passes an unreachable picture on and never builds an image', async () => {
    const gone = new AssetUnreachable('Key cap picture', 'x', 4, 'gone');
    fetchAsset.mockRejectedValue(gone);
    await expect(store.warmPicture('Key cap picture', 'k.webp')).rejects.toBe(gone);
    expect(FakeImage.made).toHaveLength(0);
  });

  it('passes a missing file on with its status', async () => {
    const missing = new AssetStatusError('k.webp failed to load: HTTP 404', 404);
    fetchAsset.mockRejectedValue(missing);
    await expect(store.warmPicture('Key cap picture', 'k.webp')).rejects.toBe(missing);
  });

  it('names the byte count and the decoder cause when arrived bytes do not decode', async () => {
    fetchAsset.mockResolvedValue(new ArrayBuffer(7));
    const cause = { name: 'EncodingError', message: 'The source image cannot be decoded.' };
    vi.stubGlobal('createImageBitmap', () => Promise.reject(cause));
    const error = await store.warmPicture('Key cap picture', 'k.webp').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(store.PictureUndecodable);
    expect((error as Error).message).toContain('k.webp');
    expect((error as Error).message).toContain('7 bytes');
    expect((error as Error).message).toContain('EncodingError: The source image cannot be decoded.');
    expect((error as Error).cause).toBe(cause);
  });

  it('only logs a warm-up that fails after the bytes checked out', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fetchAsset.mockResolvedValue(new ArrayBuffer(7));
    FakeImage.decode = () => Promise.reject(new Error('lifecycle'));
    await expect(store.warmPicture('Key cap picture', 'k.webp')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('warms the same URL the CSS draws from', async () => {
    fetchAsset.mockResolvedValue(new ArrayBuffer(7));
    await store.warmPicture('Key cap picture', 'k.webp');
    expect(FakeImage.made.map((i) => i.src)).toEqual([fetchAsset.mock.calls[0]![1]]);
  });
});
