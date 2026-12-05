import { describe, expect, it } from 'vitest';
import { runNow, runStepped, SLICE, sliced, type Piece } from './stepped';

function pieces(log: string[], failAt?: string): Generator<string, number> {
  return (function* () {
    for (const name of ['a', 'b', 'c']) {
      yield name;
      if (name === failAt) throw new Error(`${name} failed`);
      log.push(`built ${name}`);
    }
    return 7;
  })();
}

const noSlice = async () => {
  throw new Error('no piece here yields a slice');
};

function slicedPieces(log: string[]): Generator<Piece, number> {
  return (function* () {
    yield 'a';
    const half = yield* sliced(halves(log));
    log.push(`built a from ${half}`);
    yield 'b';
    log.push('built b');
    return 9;
  })();
}

function* halves(log: string[]): Generator<void, number> {
  log.push('first half');
  yield;
  log.push('second half');
  return 2;
}

describe('the stepped build', () => {
  it('waits for the paint before each piece and returns the result', async () => {
    const log: string[] = [];

    const result = await runStepped(pieces(log), async (name) => void log.push(`paint before ${name}`), noSlice);

    expect(result).toBe(7);
    expect(log).toEqual(['paint before a', 'built a', 'paint before b', 'built b', 'paint before c', 'built c']);
  });

  it('rejects with the error of a piece and starts no later piece', async () => {
    const log: string[] = [];

    await expect(runStepped(pieces(log, 'b'), async (name) => void log.push(`paint before ${name}`), noSlice)).rejects.toThrow('b failed');

    expect(log).toEqual(['paint before a', 'built a', 'paint before b']);
  });

  it('runs the same pieces in one go with the same result', () => {
    const log: string[] = [];

    expect(runNow(pieces(log))).toBe(7);
    expect(log).toEqual(['built a', 'built b', 'built c']);
  });

  it('paints between the slices of a piece without marking a new step', async () => {
    const log: string[] = [];

    const result = await runStepped(slicedPieces(log), async (name) => void log.push(`paint before ${name}`), async () => void log.push('paint'));

    expect(result).toBe(9);
    expect(log).toEqual(['paint before a', 'first half', 'paint', 'second half', 'built a from 2', 'paint before b', 'built b']);
  });

  it('runs a sliced piece in one go with the same result', () => {
    const log: string[] = [];

    expect(runNow(slicedPieces(log))).toBe(9);
    expect(log).toEqual(['first half', 'second half', 'built a from 2', 'built b']);
  });

  it('turns every step of a sliced piece into one slice token', () => {
    expect([...sliced(halves([]))]).toEqual([SLICE]);
  });

  it('times the work of each piece under its name, slices included', async () => {
    let clock = 0;
    const took: [string, number][] = [];
    const timer = { now: () => (clock += 10), took: (piece: string, ms: number) => void took.push([piece, ms]) };

    await runStepped(slicedPieces([]), async () => {}, async () => {}, timer);

    expect(took).toEqual([['', 10], ['a', 10], ['a', 10], ['b', 10]]);
  });
});
