import { SESSION_SHAPES, SHAPE_LADDER, type SessionShape, type MemoryTierId } from '../data/perf';

export type DeviceClass = 'desktop' | 'handheld';

export type ChosenBy = 'device' | 'memory' | 'deaths';

export type ShapeChoice = { shape: MemoryTierId; chosenBy: ChosenBy };

export type ShapeDeath = { build: string; shape: MemoryTierId; step: string; declaredMb: number; heldMb: number | null };

type RecordStore = Pick<Storage, 'getItem' | 'setItem'>;

const RECORD_KEY = 'roam.shape-record';
const RECORD_LENGTH = 5;
const LOW_MEMORY_GB = 2;
const CLIMB_SHARE = 0.9;

export function deviceClass(media: (query: string) => boolean, touchPoints: number): DeviceClass {
  return media('(pointer: coarse)') && touchPoints > 0 ? 'handheld' : 'desktop';
}

function isShape(name: unknown): name is MemoryTierId {
  return typeof name === 'string' && (SHAPE_LADDER as readonly string[]).includes(name);
}

export function addressedShape(params: URLSearchParams): MemoryTierId | null {
  const asked = params.get('tier');
  return isShape(asked) ? asked : null;
}

function shapeBelow(shape: MemoryTierId): MemoryTierId {
  return SHAPE_LADDER[Math.min(SHAPE_LADDER.indexOf(shape) + 1, SHAPE_LADDER.length - 1)];
}

function startOf(device: DeviceClass, deviceGb: number | undefined): ShapeChoice {
  const lowMemory = deviceGb !== undefined && deviceGb <= LOW_MEMORY_GB;
  return lowMemory ? { shape: shapeBelow(device), chosenBy: 'memory' } : { shape: device, chosenBy: 'device' };
}

function shapeUnder(start: MemoryTierId, limitMb: number, declaredMbOf: (shape: MemoryTierId) => number): MemoryTierId {
  const below = SHAPE_LADDER.slice(SHAPE_LADDER.indexOf(start));
  return below.find((shape) => declaredMbOf(shape) <= limitMb) ?? below[below.length - 1];
}

export function chooseShape(device: DeviceClass, deviceGb: number | undefined, record: readonly ShapeDeath[], declaredMbOf: (shape: MemoryTierId) => number): ShapeChoice {
  const start = startOf(device, deviceGb);
  if (record.length === 0) return start;
  const fits = shapeUnder(start.shape, Math.min(...record.map((death) => death.declaredMb)) * CLIMB_SHARE, declaredMbOf);
  return fits === start.shape ? start : { shape: fits, chosenBy: 'deaths' };
}

function isHeld(heldMb: unknown): boolean {
  return heldMb === null || Number.isFinite(heldMb);
}

function isDeath(entry: unknown): entry is ShapeDeath {
  if (typeof entry !== 'object' || entry === null) return false;
  const { build, shape, step, declaredMb, heldMb } = entry as Record<string, unknown>;
  return [typeof build === 'string', isShape(shape), typeof step === 'string', Number.isFinite(declaredMb), isHeld(heldMb)].every(Boolean);
}

function parsedRecord(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function readShapeRecord(store: Pick<Storage, 'getItem'>): ShapeDeath[] {
  const text = store.getItem(RECORD_KEY);
  if (text === null) return [];
  const parsed = parsedRecord(text);
  const entries: unknown[] = Array.isArray(parsed) ? parsed : [];
  const deaths = entries.filter(isDeath);
  if (!Array.isArray(parsed) || deaths.length < entries.length) console.warn(`The shape record held ${Array.isArray(parsed) ? `${entries.length - deaths.length} entries it could not read` : 'no list'}, so those deaths are dropped`);
  return deaths;
}

export function recordShapeDeath(store: RecordStore, death: ShapeDeath): void {
  store.setItem(RECORD_KEY, JSON.stringify([...readShapeRecord(store), death].slice(-RECORD_LENGTH)));
}

let session: ShapeChoice = { shape: 'desktop', chosenBy: 'device' };

export function installMemoryTier(choice: ShapeChoice): SessionShape {
  session = choice;
  return SESSION_SHAPES[choice.shape];
}

export function sessionTier(): MemoryTierId {
  return session.shape;
}

export function sessionChoice(): ShapeChoice {
  return session;
}

export function sessionShape(): SessionShape {
  return SESSION_SHAPES[session.shape];
}
