import * as THREE from 'three';
import type { V3 } from '../../phys/frames';
import { EMISSION_LOOK } from './particles/emissions';
import type { ParticleLook } from './particles/particles';
import type { Muzzle } from './projectiles';

export const JET = { perSecond: 150, cone: 0.35, sweepMs: 160 } as const;

export type JetFrame = { stream: string; seq: number; flight: object; muzzle: Muzzle; to: V3; dt: number; resumed: boolean };

export type JetSink = { frame(j: JetFrame): void; landed(stream: string, flight: object): void; clear(): void };

type Spawner = { spawn(p: V3, vel: V3, look: ParticleLook, scale: number): void };

type Stream = { seq: number; flight: object; from: THREE.Vector3; to: THREE.Vector3; sweptMs: number };

export class FlameJets implements JetSink {
  private streams = new Map<string, Stream>();
  private aim = new THREE.Vector3();
  private origin = new THREE.Vector3();
  private vel = new THREE.Vector3();

  constructor(private glow: Spawner) {}

  frame(j: JetFrame): void {
    if (j.resumed) return;
    const stream = this.streamFor(j);
    if (!stream) return;
    stream.sweptMs += j.dt * 1000;
    this.eased(stream);
    this.origin.set(j.muzzle.pos.x, j.muzzle.pos.y, j.muzzle.pos.z);
    this.emit(j.dt);
  }

  landed(stream: string, flight: object): void {
    if (this.streams.get(stream)?.flight === flight) this.streams.delete(stream);
  }

  clear(): void {
    this.streams.clear();
  }

  private streamFor(j: JetFrame): Stream | null {
    const current = this.streams.get(j.stream);
    if (current && j.seq < current.seq) return null;
    if (current && j.seq === current.seq) return current;
    const target = new THREE.Vector3(j.to.x, j.to.y, j.to.z);
    if (!current) return this.begin(j, target, target);
    this.eased(current);
    return this.begin(j, this.aim.clone(), target);
  }

  private begin(j: JetFrame, from: THREE.Vector3, to: THREE.Vector3): Stream {
    const stream = { seq: j.seq, flight: j.flight, from, to, sweptMs: 0 };
    this.streams.set(j.stream, stream);
    return stream;
  }

  private eased(s: Stream): void {
    this.aim.lerpVectors(s.from, s.to, Math.min(1, s.sweptMs / JET.sweepMs));
  }

  private emit(dt: number): void {
    const look = EMISSION_LOOK.flameJet;
    this.glow.spawn(this.origin, { x: 0, y: 0, z: 0 }, EMISSION_LOOK.nozzle, 1);
    const reach = this.vel.subVectors(this.aim, this.origin).divideScalar(look.life);
    const lift = (look.gravity * look.life) / 2;
    for (let n = Math.floor(JET.perSecond * dt + Math.random()); n > 0; n--) {
      const ahead = Math.random() * dt;
      const at = { x: this.origin.x + reach.x * ahead, y: this.origin.y + reach.y * ahead, z: this.origin.z + reach.z * ahead };
      const spread = JET.cone * 2;
      const vel = { x: reach.x + (Math.random() - 0.5) * spread, y: reach.y + lift + (Math.random() - 0.5) * spread, z: reach.z + (Math.random() - 0.5) * spread };
      this.glow.spawn(at, vel, look, 0.8 + Math.random() * 0.4);
    }
  }
}

export const NO_JETS: JetSink = { frame: () => undefined, landed: () => undefined, clear: () => undefined };
