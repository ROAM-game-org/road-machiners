import { describe, expect, it } from 'vitest';
import { FlameJets, JET, type JetFrame } from './flameJet';
import { EMISSION_LOOK } from './particles/emissions';

type Spawn = { p: { x: number; y: number; z: number }; vel: { x: number; y: number; z: number }; look: unknown };

function jets() {
  const spawns: Spawn[] = [];
  const sink = { spawn: (p: Spawn['p'], vel: Spawn['vel'], look: unknown) => void spawns.push({ p: { ...p }, vel: { ...vel }, look }) };
  return { spawns, jets: new FlameJets(sink) };
}

const flightA = {};
const flightB = {};

function frame(over: Partial<JetFrame>): JetFrame {
  return { stream: 'v1:gun', seq: 0, flight: flightA, muzzle: { pos: { x: 0, y: 1, z: 0 }, dir: { x: 1, y: 0, z: 0 } }, to: { x: 20, y: 1, z: 0 }, dt: 1 / 30, resumed: false, ...over };
}

const flames = (spawns: Spawn[]) => spawns.filter((s) => s.look === EMISSION_LOOK.flameJet);

describe('flame jet', () => {
  it('spawns flames and one nozzle glow from the live muzzle', () => {
    const t = jets();
    t.jets.frame(frame({ dt: 0.1 }));
    expect(flames(t.spawns).length).toBeGreaterThan(0);
    expect(t.spawns.filter((s) => s.look === EMISSION_LOOK.nozzle)).toHaveLength(1);
    expect(t.spawns[0].p).toEqual({ x: 0, y: 1, z: 0 });
  });

  it('sends a flame to the aim point over its life', () => {
    const t = jets();
    t.jets.frame(frame({ dt: 0.1 }));
    const life = EMISSION_LOOK.flameJet.life;
    for (const s of flames(t.spawns)) expect(s.vel.x * life).toBeCloseTo(20, 0);
  });

  it('lets only the newest flight of a stream emit', () => {
    const t = jets();
    t.jets.frame(frame({}));
    t.jets.frame(frame({ seq: 1, flight: flightB }));
    const before = t.spawns.length;
    t.jets.frame(frame({ dt: 0.2 }));
    expect(t.spawns.length).toBe(before);
    t.jets.frame(frame({ seq: 1, flight: flightB, dt: 0.2 }));
    expect(t.spawns.length).toBeGreaterThan(before);
  });

  it('sweeps from the old aim point to the new one without a jump', () => {
    const t = jets();
    t.jets.frame(frame({ dt: 0.1 }));
    t.spawns.length = 0;
    t.jets.frame(frame({ seq: 1, flight: flightB, to: { x: 20, y: 1, z: 10 }, dt: 0.01 }));
    const first = flames(t.spawns)[0];
    expect(Math.abs(first.vel.z * EMISSION_LOOK.flameJet.life)).toBeLessThan(2);
    t.spawns.length = 0;
    t.jets.frame(frame({ seq: 1, flight: flightB, to: { x: 20, y: 1, z: 10 }, dt: JET.sweepMs / 1000 }));
    const last = flames(t.spawns).at(-1)!;
    expect(last.vel.z * EMISSION_LOOK.flameJet.life).toBeCloseTo(10, 0);
  });

  it('draws nothing for a resumed flight', () => {
    const t = jets();
    t.jets.frame(frame({ resumed: true, dt: 0.5 }));
    expect(t.spawns).toHaveLength(0);
  });

  it('stops its stream when the newest flight lands', () => {
    const t = jets();
    t.jets.frame(frame({}));
    t.jets.landed('v1:gun', flightA);
    t.jets.frame(frame({ seq: 0 }));
    t.spawns.length = 0;
    t.jets.landed('v1:gun', flightB);
    t.jets.frame(frame({ seq: 0 }));
    expect(t.spawns.length).toBeGreaterThan(0);
  });
});
