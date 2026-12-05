import { SHAPE_LADDER, type MemoryTierId } from '../data/perf';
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

export type StartedShape = { choice: ShapeChoice; died: ShapeDeath | null; record: ShapeDeath[] };

export type DeviceFacts = { deviceGb?: number; cores: number; screen: { width: number; height: number; pixelRatio: number }; shadows: string };

export type ReportStart = ShapeChoice & DeviceFacts & { deadShape?: MemoryTierId; declaredMb: number; record: ShapeDeath[] };

export class SteppedDown extends Error {
  constructor(from: MemoryTierId, to: MemoryTierId) {
    super(`${from} to ${to}`);
    this.name = 'SteppedDown';
  }
}

function shapeDeathOf(unfinished: UnfinishedBoot): ShapeDeath | null {
  const { shape, declaredMb, version, step, held } = unfinished;
  if (shape === undefined || declaredMb === undefined) return null;
  return { build: version, shape, step, declaredMb, heldMb: held?.peakMb ?? null };
}

export function noteShapeDeath(store: RecordStore, unfinished: UnfinishedBoot | null, discarded: boolean): ShapeDeath | null {
  if (!unfinished || deathKindOf(unfinished, discarded) !== 'died') return null;
  const death = shapeDeathOf(unfinished);
  if (death) recordShapeDeath(store, death);
  return death;
}

function choiceOf(facts: StartFacts, record: readonly ShapeDeath[]): ShapeChoice {
  const asked = addressedShape(facts.params);
  return asked ? { shape: asked, chosenBy: 'device' } : chooseShape(facts.device, facts.deviceGb, record, facts.declaredMbOf);
}

export function startShape(store: RecordStore, facts: StartFacts): StartedShape {
  const died = noteShapeDeath(store, facts.unfinished, facts.discarded);
  const record = readShapeRecord(store);
  return { choice: choiceOf(facts, record), died, record };
}

export function reportStartOf({ choice, died, record }: StartedShape, declaredMb: number, device: DeviceFacts): ReportStart {
  return { ...choice, ...device, ...(died && { deadShape: died.shape }), declaredMb, record };
}

export function steppedDownOf({ choice, died }: StartedShape): SteppedDown | null {
  if (!died || choice.chosenBy !== 'deaths') return null;
  return SHAPE_LADDER.indexOf(choice.shape) > SHAPE_LADDER.indexOf(died.shape) ? new SteppedDown(died.shape, choice.shape) : null;
}
