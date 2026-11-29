
import { MIX, type Bus } from "../data/sounds";

type Mix = typeof MIX;
type StingDuckShape = Mix["stingDuck"];

export function stingDuckLevelAt(shape: StingDuckShape, from: number, start: number, t: number): number {
  if (!Number.isFinite(t) || !Number.isFinite(start) || !Number.isFinite(from)) throw new Error("Sting duck needs finite times");
  const attack = shape.attackMs / 1000;
  const hold = shape.holdMs / 1000;
  const release = shape.releaseMs / 1000;
  const since = t - start;
  if (since <= 0) return from;
  if (since < attack) return from + (shape.level - from) * (since / attack);
  if (since <= attack + hold) return shape.level;
  if (since < attack + hold + release) return shape.level + (1 - shape.level) * ((since - attack - hold) / release);
  return 1;
}

export class Mixer {
  readonly ctx = new AudioContext();
  private master = this.ctx.createGain();
  private buses: Record<Bus, GainNode>;
  private accent: GainNode;
  private ducked: GainNode;
  private underUi: GainNode;
  private lastDuck = -Infinity;
  private stingDucked: { from: number; start: number } | null = null;

  constructor(private readonly mix: Mix) {
    this.master.connect(this.ctx.destination);
    this.underUi = this.bus("sfx", 1, this.master);
    const comp = this.compressor(mix);
    this.accent = this.bus("sfx", mix.busVolume.sfx, comp);
    this.ducked = this.bus("sfx", 1, comp);
    this.buses = {
      ui: this.bus("ui", mix.busVolume.ui, this.master),
      sfx: this.bus("sfx", mix.busVolume.sfx, this.ducked),
      ambient: this.bus("ambient", mix.busVolume.ambient, this.underUi),
      music: this.bus("music", mix.busVolume.music, this.underUi),
    };
  }

  input(bus: Bus): AudioNode {
    return this.buses[bus];
  }

  accentInput(): AudioNode {
    return this.accent;
  }

  duck(at: number): void {
    const a = this.mix.accent;
    if (at - this.lastDuck < a.minGapMs / 1000) return;
    this.lastDuck = at;
    const g = this.ducked.gain;
    const down = at + a.attackMs / 1000;
    g.cancelScheduledValues(at);
    g.setValueAtTime(1, at);
    g.linearRampToValueAtTime(a.duck, down);
    g.setValueAtTime(a.duck, down + a.holdMs / 1000);
    g.linearRampToValueAtTime(1, down + (a.holdMs + a.releaseMs) / 1000);
  }

  stingDuck(at: number): void {
    const d = this.mix.stingDuck;
    const from = this.stingDucked ? stingDuckLevelAt(d, this.stingDucked.from, this.stingDucked.start, at) : 1;
    const down = at + d.attackMs / 1000;
    const holdEnd = down + d.holdMs / 1000;
    const g = this.underUi.gain;
    g.cancelScheduledValues(at);
    g.setValueAtTime(from, at);
    g.linearRampToValueAtTime(d.level, down);
    g.setValueAtTime(d.level, holdEnd);
    g.linearRampToValueAtTime(1, holdEnd + d.releaseMs / 1000);
    this.stingDucked = { from, start: at };
  }

  setBusVolume(bus: Bus, volume: number): void {
    this.buses[bus].gain.value = volume;
    if (bus === "sfx") this.accent.gain.value = volume;
  }

  setMuted(muted: boolean): void {
    this.master.gain.value = muted ? 0 : 1;
  }

  unlockOn(target: EventTarget): void {
    const gestures = ["pointerup", "click", "keydown"];
    const unlock = () => {
      if (this.ctx.state === "running") return;
      this.ctx.resume().then(() => {
        if (this.ctx.state === "running") gestures.forEach((g) => target.removeEventListener(g, unlock, true));
      });
    };
    gestures.forEach((g) => target.addEventListener(g, unlock, true));
  }

  private bus(bus: Bus, volume: number, out: AudioNode): GainNode {
    const g = this.ctx.createGain();
    g.gain.value = volume;
    g.connect(out);
    return g;
  }

  private compressor(mix: Mix): AudioNode {
    const c = mix.compressor;
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = c.threshold;
    comp.knee.value = c.knee;
    comp.ratio.value = c.ratio;
    comp.attack.value = c.attack;
    comp.release.value = c.release;
    comp.connect(this.bus("sfx", c.makeup, this.underUi));
    return comp;
  }
}
