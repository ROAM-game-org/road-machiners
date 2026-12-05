import type { MemoryTierId } from '../data/perf';
import { deathKindOf, type UnfinishedBoot } from './boot-marker';
import { addressedShape, chooseShape, readShapeRecord, recordShapeDeath, type DeviceClass, type ShapeChoice, type ShapeDeath } from './memory-tier';

type RecordStore = Pick<Storage, 'getItem' | 'setItem'>;

export type StartFacts = {
  unfinished: UnfinishedBoot | null;
  discarded: boolean;
  device: DeviceClass;
  deviceGb: number | undefined;
  params: URLSearchParams;
  declaredMbOf: (shape: MemoryTierId) => number;
};

function shapeDeathOf(unfinished: UnfinishedBoot): ShapeDeath | null {
  const { shape, declaredMb, version, step, held } = unfinished;
  if (shape === undefined || declaredMb === undefined) return null;
  return { build: version, shape, step, declaredMb, heldMb: held?.peakMb ?? null };
}

export function noteShapeDeath(store: RecordStore, unfinished: UnfinishedBoot | null, discarded: boolean): void {
  if (!unfinished || deathKindOf(unfinished, discarded) !== 'died') return;
  const death = shapeDeathOf(unfinished);
  if (death) recordShapeDeath(store, death);
}

export function startShape(store: RecordStore, facts: StartFacts): ShapeChoice {
  noteShapeDeath(store, facts.unfinished, facts.discarded);
  const asked = addressedShape(facts.params);
  if (asked) return { shape: asked, chosenBy: 'device' };
  return chooseShape(facts.device, facts.deviceGb, readShapeRecord(store), facts.declaredMbOf);
}
