import * as THREE from 'three';
import type { World } from '../../sim/types';
import { DustCloudsView } from './dust';
import { HazardViews, type TurnClock } from './hazards';
import type { FxCards } from './particles/cards';
import type { PulseWave } from './pulse';
import type { VehicleView } from './vehicle';

export class CloudViews {
  private readonly dust = new DustCloudsView();
  private readonly hazards = new HazardViews();
  readonly root = new THREE.Group();

  constructor() {
    this.root.add(this.dust.root, this.hazards.root);
  }

  update(world: World, views: ReadonlyMap<string, VehicleView>, nowMs: number, clocks: { dust: TurnClock | null; hazards: TurnClock | null }, camera: THREE.Camera, cards: FxCards): void {
    this.dust.update(world, world.terrain, nowMs, views, clocks.dust, camera);
    this.hazards.update(world, world.terrain, views, nowMs, clocks.hazards, camera);
    this.dust.draw(cards);
    this.hazards.draw(cards);
  }

  pulseWaves(): readonly PulseWave[] {
    return this.hazards.pulseWaves();
  }
}
