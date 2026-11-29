import { describe, expect, it, vi } from 'vitest';
import type { Cue } from '../data/sounds';
import { SoundBank } from './bank';
import type { Mixer } from './mixer';
import { SoundPlayer } from './player';

const SOUNDS = {
  hit: { files: ['hit.ogg'], bus: 'sfx', volume: 1, pitchJitter: 0, maxVoices: 4 },
  sting: { files: ['sting.ogg'], bus: 'ui', volume: 1, pitchJitter: 0, maxVoices: 1, ducksMix: true },
  money: { files: ['money.ogg'], bus: 'ui', volume: 1, pitchJitter: 0, maxVoices: 1 },
  wind: { files: ['wind.ogg'], bus: 'sfx', volume: 0.5, pitchJitter: 0, maxVoices: 1, loop: true },
} as unknown as Record<string, Cue>;
const buffer = { duration: 1 } as unknown as AudioBuffer;
const SFX_IN = { name: 'sfx' };
const ACCENT_IN = { name: 'accent' };

function param() {
  return { value: 0, setTargetAtTime: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() };
}

function setup() {
  const sources: { buffer: AudioBuffer | null; loop: boolean; playbackRate: ReturnType<typeof param>; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; connect: ReturnType<typeof vi.fn> }[] = [];
  const gains: { gain: ReturnType<typeof param>; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
  const node = () => ({ connect: vi.fn((to) => to), disconnect: vi.fn() });
  const panners: { connect: ReturnType<typeof vi.fn> }[] = [];
  const ctx = {
    currentTime: 0,
    createBufferSource: () => {
      const src = { ...node(), buffer: null, loop: false, playbackRate: param(), start: vi.fn(), stop: vi.fn() };
      sources.push(src);
      return src;
    },
    createGain: () => {
      const gain = { ...node(), gain: param() };
      gains.push(gain);
      return gain;
    },
    createStereoPanner: () => {
      const pan = { ...node(), pan: { value: 0 } };
      panners.push(pan);
      return pan;
    },
  };
  const mixer = { ctx, input: () => SFX_IN, accentInput: () => ACCENT_IN, duck: vi.fn(), stingDuck: vi.fn() } as unknown as Mixer;
  const bank = new SoundBank(['hit.ogg', 'wind.ogg', 'sting.ogg', 'money.ogg']);
  return { sources, gains, panners, mixer, bank, player: new SoundPlayer(mixer, bank, SOUNDS) };
}

const at = { pan: 0, gain: 1 };

describe('SoundPlayer with a pending file', () => {
  it('plays nothing for a one-shot, even after the file arrives', () => {
    const { sources, bank, player } = setup();
    player.play('hit', at, 0);
    bank.set('hit.ogg', buffer);
    expect(sources).toHaveLength(0);
  });

  it('plays a one-shot whose file is here', () => {
    const { sources, bank, player } = setup();
    bank.set('hit.ogg', buffer);
    player.play('hit', at, 0);
    expect(sources).toHaveLength(1);
    expect(sources[0].start).toHaveBeenCalled();
  });

  it('starts a pending loop on arrival at its last rate and gain', () => {
    const { sources, gains, bank, player } = setup();
    const handle = player.loop('wind', at);
    handle.set(1.5, 0.4);
    expect(sources).toHaveLength(0);
    bank.set('wind.ogg', buffer);
    expect(sources).toHaveLength(1);
    expect(sources[0].loop).toBe(true);
    expect(sources[0].playbackRate.value).toBe(1.5);
    expect(sources[0].start).toHaveBeenCalled();
    expect(gains[0].gain.setTargetAtTime).toHaveBeenLastCalledWith(0.5 * 0.4, 0, expect.any(Number));
  });

  it('does not start a pending loop that was stopped', () => {
    const { sources, bank, player } = setup();
    player.loop('wind', at).stop(100);
    bank.set('wind.ogg', buffer);
    expect(sources).toHaveLength(0);
  });

  it('does not start a pending loop that was given a one-time envelope', () => {
    const { sources, bank, player } = setup();
    player.loop('wind', at).once([{ at: 0, rate: 1, gain: 1 }]);
    bank.set('wind.ogg', buffer);
    expect(sources).toHaveLength(0);
  });

  it('forwards calls to the started loop after arrival', () => {
    const { sources, bank, player } = setup();
    const handle = player.loop('wind', at);
    bank.set('wind.ogg', buffer);
    handle.stop(100);
    expect(sources[0].stop).toHaveBeenCalled();
  });
});

describe('SoundPlayer voices', () => {
  it('fades out the oldest copy of a cue at its cap and plays the new one', () => {
    const { sources, bank, player } = setup();
    bank.set('hit.ogg', buffer);
    for (let k = 0; k < 5; k++) player.play('hit', at, 0);
    expect(sources).toHaveLength(5);
    expect(sources[0].stop).toHaveBeenCalledOnce();
    expect(sources.slice(1).every((s) => s.stop.mock.calls.length === 0)).toBe(true);
    expect(sources[4].start).toHaveBeenCalledOnce();
  });

  it('does not cut a copy that already ended', () => {
    const { sources, bank, player } = setup();
    bank.set('hit.ogg', buffer);
    for (let k = 0; k < 4; k++) player.play('hit', at, 0);
    for (const s of sources) (s as unknown as { onended: () => void }).onended();
    player.play('hit', at, 0);
    expect(sources.every((s) => s.stop.mock.calls.length === 0)).toBe(true);
  });
});

describe('SoundPlayer accents', () => {
  it('routes an accent past the duck and a plain play into its bus', () => {
    const { panners, bank, player } = setup();
    bank.set('hit.ogg', buffer);
    player.play('hit', { pan: 0, gain: 1, accent: true }, 0);
    player.play('hit', at, 0);
    expect(panners[0].connect).toHaveBeenCalledWith(ACCENT_IN);
    expect(panners[1].connect).toHaveBeenCalledWith(SFX_IN);
  });

  it('asks the mixer to duck at the delay from now', () => {
    const { mixer, player } = setup();
    player.duck(250);
    expect(mixer.duck).toHaveBeenCalledWith(0.25);
  });
});

describe('SoundPlayer sting duck', () => {
  it('ducks the mix once, at the start of a flagged sting whose file is here', () => {
    const { bank, mixer, player } = setup();
    bank.set('sting.ogg', buffer);
    player.play('sting', at, 250);
    expect(mixer.stingDuck).toHaveBeenCalledOnce();
    expect(mixer.stingDuck).toHaveBeenCalledWith(0.25);
  });

  it('does not duck while the sting file is pending', () => {
    const { mixer, player } = setup();
    player.play('sting', at, 0);
    expect(mixer.stingDuck).not.toHaveBeenCalled();
  });

  it('does not duck for an unflagged ui cue', () => {
    const { bank, mixer, player } = setup();
    bank.set('money.ogg', buffer);
    player.play('money', at, 0);
    expect(mixer.stingDuck).not.toHaveBeenCalled();
  });
});
