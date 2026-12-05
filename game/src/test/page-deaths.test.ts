import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { censusOf, readDeath, readFolder, readSlowStart, readSteppedDown } from '../../scripts/page-deaths.mjs';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';

function report(name: string, message: string, userAgent = CHROME) {
  return { error: { name, message }, userAgent, build: 'abc1234', version: '2.1.0' };
}

const DIED = report('PageDied', 'The page of 2.1.0 died in play/new/starting-the-turn-worker with no unload. The next start came 28 s after the step began. The page last answered 28 s before it stopped. The longest gap between two answers was 2 s. Memory: 1840 of 4096 MB, device 8 GB.');
const LEFT = report('StartLeft', 'The start of 2.1.0 was left in boot/menu/building-the-crest. It ended with page-hide 0 s into the step and never finished. The page last answered 4 s before it stopped. The longest gap between two answers was 3 s.', SAFARI);
const DISCARDED = report('PageDiscarded', 'The browser discarded the page of 2.1.0 in boot/slot/building-the-tiles. The next start came 40 s after the step began.', FIREFOX);
const HELD = report('PageDied', 'The page of 2.2.0 died in play/new/playing with no unload. The next start came 20 s after the step began. Held: 700 MB on the GPU, 300 MB in arrays, 150 MB of sound, 250 MB in the worker, peak 1500 MB. Memory: device 4 GB.', SAFARI);
const SLOW = report('SlowStart', 'The start of 2.2.0 froze the page for 6.2 s in boot/new/building-the-road-field. The slowest piece in it was building the ground tiles. Held: 300 MB on the GPU, 200 MB in arrays, 100 MB of sound, 150 MB in the worker, peak 760 MB.', SAFARI);
const OLD_CLOSED = report('BootUnfinished', 'The last start of 2.0.0 did not finish. It died in the step: building the first cells, started from: new. The page was closed or reloaded 6 s into the step. The page last answered 6 s before it stopped.');
const OLD_HIDDEN = report('BootUnfinished', 'The last start of 2.0.0 did not finish. It died in the step: building the HUD, started from: menu. The page was hidden 2 s into the step and never came back to finish it.');
const OLD_DIED = report('AfterBootDied', 'The game of 2.0.0 died after its start finished, in the step: starting the turn worker, started from: new. The page stopped with no unload; the next start came 30 s after the step began. The page last answered 70 s before it stopped. Memory: 2600 of 4096 MB, device 8 GB.');

describe('reading one death from a report', () => {
  it('reads each new kind with its phase, step and engine', () => {
    expect(readDeath(DIED)).toEqual({ kind: 'died', phase: 'play', step: 'starting the turn worker', engine: 'chromium', build: 'abc1234', beatAgeS: 28, memoryMb: 1840, heldMb: null, deadShape: null, declaredMb: null, deviceGb: null, recordLength: null, stepPair: null, notMemory: false });
    expect(readDeath(LEFT)).toEqual({ kind: 'left', phase: 'boot', step: 'building the crest', engine: 'webkit', build: 'abc1234', beatAgeS: 4, memoryMb: null, heldMb: null, deadShape: null, declaredMb: null, deviceGb: null, recordLength: null, stepPair: null, notMemory: false });
    expect(readDeath(DISCARDED)).toEqual({ kind: 'discarded', phase: 'boot', step: 'building the tiles', engine: 'firefox', build: 'abc1234', beatAgeS: null, memoryMb: null, heldMb: null, deadShape: null, declaredMb: null, deviceGb: null, recordLength: null, stepPair: null, notMemory: false });
  });

  it('reads what the game held as the sum of its four categories', () => {
    expect(readDeath(HELD)).toMatchObject({ kind: 'died', step: 'playing', heldMb: 1400, memoryMb: null });
  });

  it('sorts the old messages by how they ended', () => {
    expect(readDeath(OLD_CLOSED)).toMatchObject({ kind: 'left', phase: 'boot', step: 'building the first cells' });
    expect(readDeath(OLD_HIDDEN)).toMatchObject({ kind: 'left', phase: 'boot', step: 'building the HUD' });
    expect(readDeath(OLD_DIED)).toMatchObject({ kind: 'died', phase: 'play', step: 'starting the turn worker', beatAgeS: 70, memoryMb: 2600 });
  });

  it('reads no death from other errors, slow starts or player reports', () => {
    expect(readDeath(report('TypeError', 'x is undefined'))).toBeNull();
    expect(readDeath(SLOW)).toBeNull();
    expect(readDeath({ context: {}, kind: 'bug', text: 'my truck froze' })).toBeNull();
  });
});

function death(shape: string, declaredMb: number, heldMb: number | null) {
  return { build: '2.160.0', shape, step: 'building the world', declaredMb, heldMb };
}

function shaped(record: ReturnType<typeof death>[], deviceGb = 4) {
  const start = { shape: 'lean', chosenBy: 'deaths', deadShape: record.at(-1)!.shape, declaredMb: 780, deviceGb, cores: 6, screen: { width: 844, height: 390, pixelRatio: 3 }, shadows: 'full', record };
  return { ...report('PageDied', 'The page of 2.160.0 died in boot/new/building-the-world with no unload. The next start came 30 s after the step began.', SAFARI), start };
}

const DIED_HANDHELD = shaped([death('handheld', 1096, 900)]);
const DIED_AGAIN_LEAN = shaped([death('handheld', 1096, 900), death('lean', 780, 700)]);
const DIED_AT_FLOOR = shaped([death('floor', 640, 600)], 2);
const DIED_LIGHT = shaped([death('lean', 780, 900), death('lean', 780, 300)]);
const HELD_LEAN = report('SteppedDown', 'handheld to lean', SAFARI);

describe('reading the shape a death ran in', () => {
  it('reads the dead shape, its declared peak, the device and the record', () => {
    expect(readDeath(DIED_HANDHELD)).toMatchObject({ kind: 'died', deadShape: 'handheld', declaredMb: 1096, deviceGb: 4, recordLength: 1, stepPair: null, notMemory: false });
  });

  it('reads a death right after a step down as that pair dying again', () => {
    expect(readDeath(DIED_AGAIN_LEAN)).toMatchObject({ deadShape: 'lean', stepPair: 'handheld to lean' });
  });

  it('counts a death at floor, or one holding under half of the earlier deaths, as not explained by memory', () => {
    expect(readDeath(DIED_AT_FLOOR)).toMatchObject({ notMemory: true });
    expect(readDeath(DIED_LIGHT)).toMatchObject({ notMemory: true, stepPair: null });
    expect(readDeath(DIED_AGAIN_LEAN)).toMatchObject({ notMemory: false });
  });

  it('reads a step down note as the pair that held, and nothing from a death', () => {
    expect(readSteppedDown(HELD_LEAN)).toEqual({ pair: 'handheld to lean' });
    expect(readSteppedDown(DIED_HANDHELD)).toBeNull();
  });
});

describe('the shape census', () => {
  it('prints each shape pair with the step downs that held and those that died again', () => {
    const deaths = [DIED_HANDHELD, DIED_AGAIN_LEAN, DIED_AT_FLOOR, DIED_LIGHT].map((r) => readDeath(r)!);
    expect(censusOf(deaths, 0, [], [readSteppedDown(HELD_LEAN)!, readSteppedDown(HELD_LEAN)!]).slice(-6)).toEqual([
      'dead shape: lean 2, handheld 1, floor 1',
      'declared: 500 to 1000 MB 3, 1000 to 1500 MB 1',
      'device: 4 GB 3, 2 GB 1',
      'record: 1 deaths 2, 2 deaths 2',
      'step downs: handheld to lean held 2, died again 1',
      'not explained by memory: 2',
    ]);
  });
});

describe('reading a slow start', () => {
  it('reads its step, its length and its engine', () => {
    expect(readSlowStart(SLOW)).toEqual({ step: 'building the road field', seconds: 6.2, engine: 'webkit' });
  });

  it('reads nothing from a death', () => {
    expect(readSlowStart(DIED)).toBeNull();
  });
});

describe('the held census', () => {
  it('buckets each death by what the game held, and counts reports with no line as no reading', () => {
    const deaths = [HELD, DIED].map((r) => readDeath(r)!);
    const small = { ...deaths[0], heldMb: 640 };
    const huge = { ...deaths[0], heldMb: 2400 };

    expect(censusOf([...deaths, small, huge], 0).find((line) => line.startsWith('held:'))).toBe('held: 1000 to 1500 MB 1, no reading 1, under 1000 MB 1, over 2000 MB 1');
  });
});

describe('the death census', () => {
  let folder = '';
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  function write(name: string, body: unknown) {
    writeFileSync(join(folder, name), gzipSync(JSON.stringify(body)));
  }

  it('counts every report file once and the broken ones as unread', () => {
    folder = mkdtempSync(join(tmpdir(), 'page-deaths-'));
    write('a.json.gz', DIED);
    write('b.json.gz', LEFT);
    write('c.json.gz', DISCARDED);
    write('d.json.gz', OLD_CLOSED);
    write('e.json.gz', OLD_HIDDEN);
    write('f.json.gz', OLD_DIED);
    write('g.json.gz', { context: {}, kind: 'bug', text: 'my truck froze' });
    write('i.json.gz', SLOW);
    writeFileSync(join(folder, 'h.json.gz'), 'not gzip');

    const { deaths, files, unread, slow } = readFolder(folder);

    expect(files).toBe(9);
    expect(unread).toBe(1);
    expect(deaths).toHaveLength(6);
    expect(censusOf(deaths, unread, slow)).toEqual([
      'slow starts 1, not deaths',
      'slow step: building the road field 1',
      'slow engine: webkit 1',
      'deaths 6, unread 1',
      'kind: left 3, died 2, discarded 1',
      'phase: boot 4, play 2',
      'step: starting the turn worker 2, building the crest 1, building the tiles 1, building the first cells 1, building the HUD 1',
      'engine: chromium 4, webkit 1, firefox 1',
      'build: abc1234 6',
      'last answer: under 10 s 2, unknown 2, 10 to 60 s 1, over 60 s 1',
      'memory: unknown 4, 1500 to 2000 MB 1, 2500 to 3000 MB 1',
      'held: no reading 6',
      'dead shape: no shape 6',
      'declared: unknown 6',
      'device: unknown 6',
      'record: no start 6',
      'step downs: none',
      'not explained by memory: 0',
    ]);
  });
});
