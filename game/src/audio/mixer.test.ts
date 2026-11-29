import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MIX } from "../data/sounds";
import { Mixer, stingDuckLevelAt } from "./mixer";

class FakeParam {
  value = 0;
  setTargetAtTime = vi.fn();
  setValueAtTime = vi.fn();
  linearRampToValueAtTime = vi.fn();
  cancelScheduledValues = vi.fn();
}

class FakeNode {
  gain = Object.assign(new FakeParam(), { value: 1 });
  frequency = new FakeParam();
  threshold = new FakeParam();
  knee = new FakeParam();
  ratio = new FakeParam();
  attack = new FakeParam();
  release = new FakeParam();
  buffer: unknown = null;
  type = "";
  outs: unknown[] = [];
  connect(out: unknown) {
    this.outs.push(out);
    return out;
  }
}

class FakeContext {
  static last: FakeContext;
  state: "suspended" | "running" = "suspended";
  sampleRate = 100;
  destination = new FakeNode();
  currentTime = 0;
  gestured = false;
  resumes = 0;
  gains: FakeNode[] = [];
  constructor() {
    FakeContext.last = this;
  }
  createGain() {
    const g = new FakeNode();
    this.gains.push(g);
    return g;
  }
  createBiquadFilter = () => new FakeNode();
  createDynamicsCompressor = () => new FakeNode();
  convolvers = 0;
  createConvolver = () => {
    this.convolvers++;
    return new FakeNode();
  };
  createBuffer = (_c: number, n: number) => ({ getChannelData: () => new Float32Array(n) });
  async resume() {
    this.resumes++;
    if (this.gestured) this.state = "running";
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("Mixer", () => {
  beforeEach(() => {
    vi.stubGlobal("AudioContext", FakeContext);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("starts with the master gain open", () => {
    const mixer = new Mixer(MIX);
    expect(FakeContext.last.gains[0].gain.value).toBe(1);
    mixer.setMuted(false);
    expect(FakeContext.last.gains[0].gain.value).toBe(1);
    mixer.setMuted(true);
    expect(FakeContext.last.gains[0].gain.value).toBe(0);
  });

  it("keeps listening after a pointerdown the browser does not count as a gesture", async () => {
    const mixer = new Mixer(MIX);
    const target = new EventTarget();
    mixer.unlockOn(target);
    target.dispatchEvent(new Event("pointerdown"));
    await flush();
    expect(mixer.ctx.state).toBe("suspended");
    FakeContext.last.gestured = true;
    target.dispatchEvent(new Event("pointerup"));
    await flush();
    expect(mixer.ctx.state).toBe("running");
  });

  it("resumes on a key press and then stops listening", async () => {
    const mixer = new Mixer(MIX);
    const target = new EventTarget();
    mixer.unlockOn(target);
    FakeContext.last.gestured = true;
    target.dispatchEvent(new Event("keydown"));
    await flush();
    expect(mixer.ctx.state).toBe("running");
    const resumes = FakeContext.last.resumes;
    target.dispatchEvent(new Event("click"));
    target.dispatchEvent(new Event("pointerup"));
    await flush();
    expect(FakeContext.last.resumes).toBe(resumes);
  });

  it("adds no reverb to world sounds", () => {
    new Mixer(MIX);
    expect(FakeContext.last.convolvers).toBe(0);
  });

  it("ducks world sounds with a drop, a hold and a release, and keeps accents out of the duck", () => {
    const mixer = new Mixer(MIX);
    mixer.duck(2);
    const ramps = FakeContext.last.gains.flatMap((g) => g.gain.linearRampToValueAtTime.mock.calls);
    const a = MIX.accent;
    expect(ramps.map(([v]) => v)).toEqual([a.duck, 1]);
    expect(ramps[0][1]).toBeCloseTo(2 + a.attackMs / 1000);
    expect(ramps[1][1]).toBeCloseTo(2 + (a.attackMs + a.holdMs + a.releaseMs) / 1000);
    expect(mixer.accentInput()).not.toBe(mixer.input("sfx"));
  });

  it("skips a duck that starts inside the gap after the last one", () => {
    const mixer = new Mixer(MIX);
    mixer.duck(2);
    mixer.duck(2 + MIX.accent.minGapMs / 1000 / 2);
    mixer.duck(2 + MIX.accent.minGapMs / 1000);
    const drops = FakeContext.last.gains.flatMap((g) => g.gain.linearRampToValueAtTime.mock.calls).filter(([v]) => v === MIX.accent.duck);
    expect(drops).toHaveLength(2);
  });

  it("adds the fixed makeup gain after the compressor", () => {
    new Mixer(MIX);
    expect(FakeContext.last.gains.map((g) => g.gain.value)).toContain(MIX.compressor.makeup);
  });
});

describe("stingDuckLevelAt", () => {
  const d = MIX.stingDuck;
  const end = (d.attackMs + d.holdMs + d.releaseMs) / 1000;
  it("follows the attack, hold and release", () => {
    expect(stingDuckLevelAt(d, 1, 2, 1)).toBe(1);
    expect(stingDuckLevelAt(d, 1, 2, 2 + d.attackMs / 2000)).toBeCloseTo((1 + d.level) / 2);
    expect(stingDuckLevelAt(d, 1, 2, 3)).toBe(d.level);
    expect(stingDuckLevelAt(d, 1, 2, 2 + (d.attackMs + d.holdMs + d.releaseMs / 2) / 1000)).toBeCloseTo((1 + d.level) / 2);
    expect(stingDuckLevelAt(d, 1, 2, 2 + end)).toBe(1);
  });
  it("throws on a time that is not finite", () => {
    expect(() => stingDuckLevelAt(d, 1, 2, NaN)).toThrow();
  });
});

describe("Mixer sting duck", () => {
  beforeEach(() => {
    vi.stubGlobal("AudioContext", FakeContext);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const stage = (mixer: Mixer): FakeNode => (mixer.input("music") as unknown as FakeNode).outs[0] as FakeNode;

  it("feeds music and ambient through the stage, and ui straight to the master", () => {
    const mixer = new Mixer(MIX);
    const master = FakeContext.last.gains[0];
    const under = stage(mixer);
    expect(under.outs).toEqual([master]);
    expect(FakeContext.last.gains.some((g) => g.outs.includes(under) && g.gain.value === MIX.compressor.makeup)).toBe(true);
    expect((mixer.input("ambient") as unknown as FakeNode).outs).toEqual([under]);
    expect((mixer.input("ui") as unknown as FakeNode).outs).toEqual([master]);
  });

  it("ducks, holds and releases at the MIX times", () => {
    const mixer = new Mixer(MIX);
    const g = stage(mixer).gain;
    const d = MIX.stingDuck;
    mixer.stingDuck(2);
    const down = 2 + d.attackMs / 1000;
    const holdEnd = down + d.holdMs / 1000;
    expect(g.setValueAtTime).toHaveBeenCalledWith(1, 2);
    expect(g.linearRampToValueAtTime).toHaveBeenCalledWith(d.level, down);
    expect(g.setValueAtTime).toHaveBeenCalledWith(d.level, holdEnd);
    expect(g.linearRampToValueAtTime).toHaveBeenLastCalledWith(1, holdEnd + d.releaseMs / 1000);
  });

  it("starts a second sting from the current level and never deeper", () => {
    const mixer = new Mixer(MIX);
    const g = stage(mixer).gain;
    const d = MIX.stingDuck;
    mixer.stingDuck(2);
    mixer.stingDuck(3);
    expect(g.setValueAtTime).toHaveBeenCalledWith(d.level, 3);
    const release = 3 + (d.attackMs + d.holdMs + d.releaseMs / 2) / 1000;
    mixer.stingDuck(release);
    const mid = g.setValueAtTime.mock.calls.find((c) => c[1] === release)?.[0];
    expect(mid).toBeGreaterThan(d.level);
    expect(mid).toBeLessThan(1);
  });

  it("leaves the stage alone when volumes and the mute change", () => {
    const mixer = new Mixer(MIX);
    const g = stage(mixer).gain;
    mixer.stingDuck(2);
    const calls = g.setValueAtTime.mock.calls.length;
    mixer.setBusVolume("music", 0.3);
    mixer.setMuted(true);
    expect(g.value).toBe(1);
    expect(g.setValueAtTime.mock.calls.length).toBe(calls);
  });
});
