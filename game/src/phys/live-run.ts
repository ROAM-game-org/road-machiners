import RAPIER from '@dimforge/rapier3d-compat';
import { PHYSICS } from '../data/physics';
import { isNear } from '../sim/far';
import type { World } from '../sim/types';
import { carsFor, freshResult, isGround, obstacleMap, ownersOf, dropControllers, renewCars, replanCar, stepWindow, syncDrive, Window, type Break, type Car, type Drive, type Stepping, type Stick, type TurnResult } from './drive';
import type { Crash } from './contacts';
import { TURN_STEPS, type VehicleFrame } from './frames';
import { noteGrounded, removeVehicle, WindowStarts, writePose } from './units';

export type StepFrames = { previous: VehicleFrame; latest: VehicleFrame };

export class LiveRun {
  readonly events = new RAPIER.EventQueue(true);
  private readonly stepping: Stepping;
  private readonly recent = new Map<string, StepFrames>();
  private window: Window | null = null;
  private starts: WindowStarts | null = null;

  constructor(private readonly d: Drive, private w: World) {
    d.world.timestep = 1 / PHYSICS.stepsPerSecond;
    const cars: Car[] = [];
    this.stepping = { world: d.world, events: this.events, d, cars, owners: ownersOf(cars), obstacleOf: obstacleMap(d) };
    this.addCars(w.vehicles.filter((v) => d.bodies[v.id] !== undefined));
  }

  get cars(): readonly Car[] {
    return this.stepping.cars;
  }

  stepFrames(id: string): StepFrames {
    const frames = this.recent.get(id);
    if (!frames) throw new Error(`Vehicle ${id} has no stepped frame yet`);
    return frames;
  }

  windowContacts(): { crashes: readonly Crash[]; breaks: readonly Break[] } {
    return this.window?.contacts ?? { crashes: [], breaks: [] };
  }

  step(stickOf: (id: string) => Stick | null): void {
    const window = this.window ?? this.openWindow();
    if (window.done >= TURN_STEPS) throw new Error(`A live second was stepped past ${TURN_STEPS} steps without takeSecond`);
    stepWindow(this.stepping, window, stickOf);
    for (const c of this.stepping.cars) {
      writePose(c);
      const latest = window.frames[c.v.id].at(-1)!;
      this.recent.set(c.v.id, { previous: this.recent.get(c.v.id)?.latest ?? latest, latest });
    }
  }

  takeSecond(): TurnResult {
    const window = this.fullWindow();
    const { d } = this;
    const { cars } = this.stepping;
    const { contacts, frames } = window;
    window.combat.finish();
    this.starts!.restore(this.w, this.w.combat.destroyedAt);
    for (const c of cars) noteGrounded(c, (handle) => isGround(d, handle));
    for (const b of contacts.breaks) delete d.obstacles[b.prop];
    const results = Object.fromEntries(cars.map((c) => [c.v.id, c.result]));
    this.window = null;
    this.starts = null;
    return { next: d, frames, crashes: contacts.crashes, breaks: contacts.breaks, landings: window.landings.all(), tears: window.lines.tears, results };
  }

  private fullWindow(): Window {
    const window = this.window;
    if (window?.done === TURN_STEPS) return window;
    throw new Error(`A live second was taken after ${window?.done ?? 0} of ${TURN_STEPS} steps`);
  }

  resync(w: World): void {
    if (this.window) throw new Error('A live second was resynced before takeSecond');
    const { d } = this;
    const { cars } = this.stepping;
    const gone = cars.filter((c) => {
      const v = w.vehicles.find((x) => x.id === c.v.id);
      return !v || !isNear(w, v) || d.shapes[c.v.id] !== v.chassisId;
    });
    for (const c of gone) dropControllers(d.world, c);
    syncDrive(d, w);
    this.w = w;
    const goneIds = new Set(gone.map((c) => c.v.id));
    cars.splice(0, cars.length, ...cars.filter((c) => !goneIds.has(c.v.id)));
    for (const id of goneIds) this.recent.delete(id);
    this.pointCars(w);
    renewCars(cars, w);
    const have = new Set(cars.map((c) => c.v.id));
    this.addCars(w.vehicles.filter((v) => d.bodies[v.id] !== undefined && !have.has(v.id)));
    this.stepping.owners = ownersOf(cars);
    this.stepping.obstacleOf = obstacleMap(d);
  }

  replan(id: string): void {
    replanCar(this.carOf(id), this.w);
  }

  adopt(w: World): void {
    this.w = w;
    this.dropGone(w);
    this.pointCars(w);
    this.window?.rebind(w);
    this.starts?.rebind(w);
  }

  free(): void {
    this.events.free();
  }

  private carOf(id: string): Car {
    const car = this.stepping.cars.find((c) => c.v.id === id);
    if (!car) throw new Error(`Vehicle ${id} has no live car`);
    return car;
  }

  private dropGone(w: World): void {
    const ids = new Set(w.vehicles.map((v) => v.id));
    const { cars } = this.stepping;
    const gone = cars.filter((c) => !ids.has(c.v.id));
    if (gone.length === 0) return;
    for (const c of gone) {
      dropControllers(this.d.world, c);
      removeVehicle(this.d, c.v.id);
      delete this.d.memory[c.v.id];
      this.recent.delete(c.v.id);
    }
    cars.splice(0, cars.length, ...cars.filter((c) => ids.has(c.v.id)));
    this.stepping.owners = ownersOf(cars);
  }

  private pointCars(w: World): void {
    for (const c of this.stepping.cars) c.v = w.vehicles.find((v) => v.id === c.v.id) ?? c.v;
  }

  private addCars(vehicles: World['vehicles']): void {
    const { cars } = this.stepping;
    const fresh = carsFor(this.d, this.w, this.d.world, this.d.memory, vehicles);
    cars.push(...fresh);
    for (const c of cars) c.field = cars;
  }

  private openWindow(): Window {
    const { cars } = this.stepping;
    for (const c of cars) {
      c.result = freshResult();
      c.kicked = false;
    }
    this.starts = new WindowStarts(cars);
    this.window = new Window(this.w, cars, true);
    return this.window;
  }
}
