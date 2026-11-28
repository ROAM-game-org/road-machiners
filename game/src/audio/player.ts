import { MIX, type Cue } from "../data/sounds";
import type { Bank } from "./bank";
import type { Mixer } from "./mixer";
import { pickVariant, VoiceBudget } from "./pick";

export type Placement = { pan: number; gain: number; accent?: true };
export type SoundSelection = { file: string; rate: number };

export type LoopHandle = {
  setGain(gain: number, rampSeconds: number): void;
  set(rate: number, gain: number): void;
  once(points: readonly EnvelopePoint[]): void;
  stop(fadeMs: number): void;
};

export type EnvelopePoint = { at: number; rate: number; gain: number };

const FRAME_SMOOTH_SECONDS = 0.02;

export class SoundPlayer {
  private last = new Map<string, number>();
  private budget = new VoiceBudget(MIX.voices.budget);
  private sounding = new Map<number, { src: AudioBufferSourceNode; gain: GainNode }>();

  constructor(private mixer: Mixer, private bank: Bank, private sounds: Record<string, Cue>) {}

  play(id: string, at: Placement, delayMs: number, selection?: SoundSelection): void {
    const cue = this.cue(id);
    if (cue.loop) throw new Error(`Sound ${id} is a loop; use loop()`);
    if (cue.ducksMix && cue.bus !== "ui") throw new Error(`Sound ${id} ducks the mix, so it must be on the ui bus`);
    const ctx = this.mixer.ctx;
    const buf = selection ? this.getBuffer(id, cue, selection.file) : this.variant(id, cue);
    if (!buf) return;
    const rate = selection ? this.checkedRate(id, selection.rate) : 1 + (Math.random() * 2 - 1) * cue.pitchJitter;
    const start = ctx.currentTime + delayMs / 1000;
    const voice = this.admit(id, cue, start + buf.duration / rate);
    if (voice === null) return;
    this.startVoice(voice, buf, rate, cue, at, start);
    if (cue.ducksMix) this.mixer.stingDuck(start);
  }

  private admit(id: string, cue: Cue, endsAt: number): number | null {
    const now = this.mixer.ctx.currentTime;
    const admitted = this.budget.admit({ cue: id, maxVoices: cue.maxVoices, budgeted: cue.bus === "sfx", now, endsAt, minGapSec: (cue.minGapMs ?? 0) / 1000 });
    if (!admitted) return null;
    for (const cut of admitted.cut) this.cut(cut);
    return admitted.id;
  }

  private startVoice(voice: number, buf: AudioBuffer, rate: number, cue: Cue, at: Placement, start: number): void {
    const src = this.mixer.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    this.sounding.set(voice, { src, gain: this.chain(src, cue, at) });
    src.onended = () => this.sounding.delete(voice);
    src.start(start);
  }

  private cut(voice: number): void {
    const playing = this.sounding.get(voice);
    if (!playing) return;
    this.sounding.delete(voice);
    const now = this.mixer.ctx.currentTime;
    const fade = MIX.voices.cutMs / 1000;
    playing.gain.gain.setTargetAtTime(0, now, fade / 3);
    playing.src.stop(now + fade);
  }

  now(): number {
    return this.mixer.ctx.currentTime;
  }

  duck(delayMs: number): void {
    this.mixer.duck(this.mixer.ctx.currentTime + delayMs / 1000);
  }

  loop(id: string, at: Placement, file?: string): LoopHandle {
    const cue = this.loopCue(id);
    const chosen = file ?? cue.files[this.nextIndex(id, cue)];
    const buffer = this.getBuffer(id, cue, chosen);
    const gain = this.chain(null, cue, at);
    if (buffer) return this.loopHandle(this.loopSource(buffer, gain), gain, cue);
    return this.pendingLoop(chosen, gain, cue);
  }

  private pendingLoop(file: string, gain: GainNode, cue: Cue): LoopHandle {
    let started: LoopHandle | null = null;
    let rate = 1;
    const ctx = this.mixer.ctx;
    const cancel = this.bank.onArrive(file, (buffer) => {
      started = this.loopHandle(this.loopSource(buffer, gain, rate), gain, cue);
    });
    const abandon = (): void => {
      cancel();
      gain.disconnect();
    };
    return {
      setGain: (g, ramp) => (started ? started.setGain(g, ramp) : gain.gain.setTargetAtTime(cue.volume * g, ctx.currentTime, ramp / 3)),
      set: (r, level) => {
        if (started) return started.set(r, level);
        rate = r;
        gain.gain.setTargetAtTime(cue.volume * level, ctx.currentTime, FRAME_SMOOTH_SECONDS);
      },
      once: (points) => (started ? started.once(points) : abandon()),
      stop: (fadeMs) => (started ? started.stop(fadeMs) : abandon()),
    };
  }

  private loopCue(id: string): Cue {
    const cue = this.cue(id);
    if (!cue.loop) throw new Error(`Sound ${id} is not a loop`);
    return cue;
  }

  private loopSource(buffer: AudioBuffer, gain: GainNode, rate = 1): AudioBufferSourceNode {
    const src = this.mixer.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.playbackRate.value = rate;
    src.connect(gain);
    src.start();
    return src;
  }

  private loopHandle(src: AudioBufferSourceNode, gain: GainNode, cue: Cue): LoopHandle {
    const ctx = this.mixer.ctx;
    return {
      setGain: (g, ramp) => gain.gain.setTargetAtTime(cue.volume * g, ctx.currentTime, ramp / 3),
      set: (rate, level) => {
        src.playbackRate.setTargetAtTime(rate, ctx.currentTime, FRAME_SMOOTH_SECONDS);
        gain.gain.setTargetAtTime(cue.volume * level, ctx.currentTime, FRAME_SMOOTH_SECONDS);
      },
      once: (points) => {
        const t = ctx.currentTime;
        const [first, ...rest] = points;
        src.playbackRate.setValueAtTime(first.rate, t + first.at);
        gain.gain.setValueAtTime(cue.volume * first.gain, t + first.at);
        for (const p of rest) {
          src.playbackRate.linearRampToValueAtTime(p.rate, t + p.at);
          gain.gain.linearRampToValueAtTime(cue.volume * p.gain, t + p.at);
        }
        src.stop(t + points[points.length - 1].at);
      },
      stop: (fadeMs) => {
        gain.gain.setTargetAtTime(0, ctx.currentTime, fadeMs / 1000 / 3);
        src.stop(ctx.currentTime + fadeMs / 1000);
      },
    };
  }

  private checkedRate(id: string, rate: number): number {
    if (!Number.isFinite(rate) || rate <= 0) throw new Error(`Invalid playback rate for ${id}`);
    return rate;
  }

  private getBuffer(id: string, cue: Cue, file: string): AudioBuffer | undefined {
    if (!cue.files.includes(file)) throw new Error(`Sound ${id} has no file ${file}`);
    return this.bank.get(file);
  }

  private cue(id: string): Cue {
    const cue = this.sounds[id];
    if (!cue) throw new Error(`Unknown sound ${id}`);
    return cue;
  }

  private nextIndex(id: string, cue: Cue): number {
    const i = pickVariant(cue.files.length, this.last.get(id) ?? null, Math.random());
    this.last.set(id, i);
    return i;
  }

  private variant(id: string, cue: Cue): AudioBuffer | undefined {
    return this.bank.get(cue.files[this.nextIndex(id, cue)]);
  }

  private route(cue: Cue, at: Placement): AudioNode {
    if (!at.accent) return this.mixer.input(cue.bus);
    if (cue.bus !== "sfx") throw new Error(`Only sfx sounds can play as an accent, not the ${cue.bus} bus`);
    return this.mixer.accentInput();
  }

  private chain(src: AudioNode | null, cue: Cue, at: Placement): GainNode {
    const ctx = this.mixer.ctx;
    const gain = ctx.createGain();
    gain.gain.value = cue.volume * at.gain;
    const pan = ctx.createStereoPanner();
    pan.pan.value = at.pan;
    src?.connect(gain);
    gain.connect(pan).connect(this.route(cue, at));
    return gain;
  }
}
