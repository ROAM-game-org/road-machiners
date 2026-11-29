import { describe, expect, it } from 'vitest';
import { easedStopMs, easedStopSteps, heldPlayMs, PlayClock, playbackFrameCapMs, SpacePause } from './play-clock';

const EASE = 100;
const CLOCK = { stopMs: EASE, startMs: EASE, stopFolds: 3 };

function frame(clock: PlayClock, run: (c: PlayClock) => void): number {
  clock.beginFrame(false);
  run(clock);
  return clock.frameMs();
}

function running(): PlayClock {
  const clock = new PlayClock(CLOCK);
  frame(clock, (c) => c.coast(EASE, true, 1));
  return clock;
}

describe('PlayClock', () => {
  it('reports the hold it was given for each frame', () => {
    const clock = running();
    clock.beginFrame(true);
    expect(clock.isHeld()).toBe(true);
    clock.beginFrame(false);
    expect(clock.isHeld()).toBe(false);
  });

  it('follows real time exactly once up to speed, times the speed', () => {
    const clock = running();
    const from = clock.nowMs();
    expect(frame(clock, (c) => c.coast(16, true, 1))).toBeCloseTo(16, 9);
    expect(frame(clock, (c) => c.coast(16, true, 2))).toBeCloseTo(32, 9);
    expect(clock.nowMs() - from).toBeCloseTo(48, 9);
  });

  it('eases in from rest instead of jumping to full speed', () => {
    const clock = new PlayClock(CLOCK);
    const ms = [1, 2, 3, 4].map(() => frame(clock, (c) => c.coast(20, true, 1)));
    expect(ms[0]).toBeLessThan(ms[1]);
    expect(ms[0]).toBeCloseTo(2, 9);
  });

  it('stops within the play time it is given, ending at rest exactly there', () => {
    for (const budget of [0, 40, 133.4]) {
      const clock = running();
      const from = clock.nowMs();
      clock.stopWithin(budget);
      for (let i = 0; i < 100; i++) frame(clock, (c) => c.coast(16.7, false, 1));
      expect(clock.nowMs() - from).toBeCloseTo(budget, 9);
      expect(clock.isMoving()).toBe(false);
    }
    expect(() => running().stopWithin(-1)).toThrow();
  });

  it('goes back to its own stop time after a stop within a budget', () => {
    const clock = running();
    clock.stopWithin(10);
    for (let i = 0; i < 100; i++) frame(clock, (c) => c.coast(16.7, false, 1));
    for (let i = 0; i < 100; i++) frame(clock, (c) => c.coast(16.7, true, 1));
    const from = clock.nowMs();
    for (let i = 0; i < 100; i++) frame(clock, (c) => c.coast(16.7, false, 1));
    expect(clock.nowMs() - from).toBeCloseTo(easedStopMs(CLOCK), 9);
  });

  it('stands still when no turn plays or is wanted', () => {
    const clock = new PlayClock(CLOCK);
    expect(frame(clock, (c) => c.coast(16, false, 1))).toBe(0);
    expect(clock.nowMs()).toBe(0);
  });

  it('slows to a stop after a turn instead of halting', () => {
    const clock = running();
    const tail = [1, 2, 3, 4, 5, 6, 7].map(() => frame(clock, (c) => c.coast(20, false, 1)));
    expect(tail[0]).toBeGreaterThan(tail[2]);
    expect(tail[2]).toBeGreaterThan(0);
    tail.slice(5).forEach((ms) => expect(ms).toBeCloseTo(0, 12));
  });

  it('speeds up while the next turn is wanted, before it plays', () => {
    const clock = new PlayClock(CLOCK);
    const lead = [1, 2, 3].map(() => frame(clock, (c) => c.coast(20, true, 1)));
    expect(lead[0]).toBeGreaterThan(0);
    expect(lead[1]).toBeGreaterThan(lead[0]);
    expect(lead[2]).toBeLessThanOrEqual(20);
  });

  it('adds the same eased stop length while stopping from full speed, at any frame rate', () => {
    for (const dt of [4, 8.3, 16.7, 33]) {
      const clock = running();
      const from = clock.nowMs();
      for (let i = 0; i < 100; i++) frame(clock, (c) => c.coast(dt, false, 1));
      expect(clock.nowMs() - from).toBeCloseTo(easedStopMs(CLOCK), 9);
      expect(clock.isMoving()).toBe(false);
    }
  });

  it('stops over its stop time and speeds up over its start time', () => {
    const clock = new PlayClock({ ...CLOCK, stopMs: 10 * EASE });
    frame(clock, (c) => c.coast(EASE, true, 1));
    for (let i = 0; i < 25; i++) frame(clock, (c) => c.coast(20, false, 1));
    expect(clock.isMoving()).toBe(true);
    for (let i = 0; i < 5; i++) frame(clock, (c) => c.coast(20, true, 1));
    expect(frame(clock, (c) => c.coast(20, true, 1))).toBeCloseTo(20, 9);
  });

  it('falls fast at first and fades out slowly, reaching rest exactly at the stop time', () => {
    const clock = new PlayClock({ ...CLOCK, stopMs: 2000 });
    frame(clock, (c) => c.coast(EASE, true, 1));
    const ms = Array.from({ length: 130 }, () => frame(clock, (c) => c.coast(16, false, 1)));
    const drops = ms.slice(1, 124).map((m, i) => ms[i] - m);
    drops.slice(1).forEach((d, i) => expect(d).toBeLessThan(drops[i]));
    const rest = ms.indexOf(0);
    expect(rest).toBeGreaterThanOrEqual(125);
    expect(rest).toBeLessThanOrEqual(126);
    ms.slice(rest).forEach((m) => expect(m).toBe(0));
    expect(clock.isMoving()).toBe(false);
  });

  it('counts the eased stop in whole physics steps, rounded up', () => {
    const played = (1 - Math.exp(-3)) / 3 - Math.exp(-3);
    expect(easedStopMs({ stopMs: 2000, stopFolds: 3 })).toBeCloseTo((2000 * played) / (1 - Math.exp(-3)), 9);
    expect(easedStopSteps({ stopMs: 2000, stopFolds: 3 }, 60)).toBe(Math.ceil((easedStopMs({ stopMs: 2000, stopFolds: 3 }) / 1000) * 60));
    expect(() => easedStopMs({ stopMs: 2000, stopFolds: 0 })).toThrow();
  });

  it('refuses time running backward', () => {
    expect(() => new PlayClock(CLOCK).coast(-EASE * 10, true, 1)).toThrow();
  });

  it('never reports negative play time while slowing, at any frame size', () => {
    const folds = [3, 5, 8];
    let seed = 12345;
    const next = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
    for (const stopFolds of folds) {
      for (let run = 0; run < 40; run++) {
        const clock = new PlayClock({ stopMs: 2000, startMs: 300, stopFolds });
        frame(clock, (c) => c.coast(300, true, 1));
        for (let i = 0; i < 4000 && clock.isMoving(); i++) {
          const realMs = 10 ** (next() * 10 - 9) * (next() < 0.5 ? 1 : 16000);
          expect(frame(clock, (c) => c.coast(Math.min(realMs, 16), false, 1))).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });
});

describe('playback frame cap', () => {
  const HITCH = 250;
  const TURN = 1000;

  it('gives a slow frame its full time and cuts a freeze', () => {
    expect(heldPlayMs(120, false, playbackFrameCapMs(1, HITCH, TURN))).toBe(120);
    expect(heldPlayMs(400, false, playbackFrameCapMs(1, HITCH, TURN))).toBe(250);
    expect(heldPlayMs(120, true, playbackFrameCapMs(1, HITCH, TURN))).toBe(0);
  });

  it('never lets one frame add more than a turn of world time', () => {
    expect(playbackFrameCapMs(8, HITCH, TURN)).toBe(125);
    const clock = running();
    const added = frame(clock, (c) => c.coast(heldPlayMs(200, false, playbackFrameCapMs(8, HITCH, TURN)), true, 8));
    expect(added).toBeLessThanOrEqual(TURN);
  });

  it('keeps the pace over uneven night frames', () => {
    const clock = running();
    const frames = [16, 120, 60, 170, 33];
    const played = frames.reduce((sum, ms) => sum + frame(clock, (c) => c.coast(heldPlayMs(ms, false, playbackFrameCapMs(2, HITCH, TURN)), true, 2)), 0);
    expect(played).toBeCloseTo(2 * frames.reduce((a, b) => a + b, 0), 5);
  });
});

const PAUSE_EASE = { stopMs: 1000, startMs: 350, stopFolds: 3 };
const PAUSE_FRAME_MS = 1000 / 60;
const PAUSE_AHEAD_MS = 100;

function paced(pace: SpacePause, frames: number, spacePaused: boolean, held = false) {
  return Array.from({ length: frames }, () => pace.frame(PAUSE_FRAME_MS, spacePaused, held, PAUSE_AHEAD_MS));
}

describe("space pause", () => {
  it("slows time down over the stop ease instead of stopping at once", () => {
    const pace = new SpacePause(new PlayClock(PAUSE_EASE));
    paced(pace, 60, false);
    const stopping = paced(pace, 70, true);
    expect(stopping[0]).toEqual({ ms: expect.any(Number), paused: false });
    expect(stopping[0].ms).toBeGreaterThan(0.9 * PAUSE_FRAME_MS);
    expect(stopping[20].ms).toBeLessThan(stopping[0].ms);
    expect(stopping.at(-1)).toEqual({ ms: PAUSE_FRAME_MS, paused: true });
  });

  it("pauses the sim once the slow time left fits in the steps already ahead, and plays those out slowly", () => {
    const pace = new SpacePause(new PlayClock(PAUSE_EASE));
    paced(pace, 60, false);
    const stopping = paced(pace, 70, true);
    const first = stopping.findIndex((f) => f.paused);
    expect(first).toBeGreaterThan(0);
    expect(stopping.slice(first).every((f) => f.paused)).toBe(true);
    const slowAfter = stopping.slice(first).filter((f) => f.ms < PAUSE_FRAME_MS);
    expect(slowAfter.length).toBeGreaterThan(5);
    const playedAfter = slowAfter.reduce((sum, f) => sum + f.ms, 0);
    expect(playedAfter).toBeLessThanOrEqual(PAUSE_AHEAD_MS + PAUSE_FRAME_MS);
    expect(playedAfter).toBeGreaterThan(0.8 * PAUSE_AHEAD_MS);
  });

  it("eases back up to full speed after a resume", () => {
    const pace = new SpacePause(new PlayClock(PAUSE_EASE));
    paced(pace, 60, false);
    paced(pace, 70, true);
    const starting = paced(pace, 30, false);
    expect(starting[0].paused).toBe(false);
    expect(starting[0].ms).toBeLessThan(0.2 * PAUSE_FRAME_MS);
    expect(starting.at(-1)!.ms).toBeCloseTo(PAUSE_FRAME_MS, 5);
  });

  it("pauses at once while time is held by something other than Space, and runs at full speed after", () => {
    const pace = new SpacePause(new PlayClock(PAUSE_EASE));
    paced(pace, 60, false);
    expect(pace.frame(PAUSE_FRAME_MS, false, true, PAUSE_AHEAD_MS)).toEqual({ ms: PAUSE_FRAME_MS, paused: true });
    expect(pace.frame(PAUSE_FRAME_MS, false, false, PAUSE_AHEAD_MS).ms).toBeCloseTo(PAUSE_FRAME_MS, 5);
  });
});
