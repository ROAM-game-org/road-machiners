export type MemoryCategory = 'gpu' | 'arrays' | 'sound' | 'worker';

export const MEMORY_CATEGORIES: readonly MemoryCategory[] = ['gpu', 'arrays', 'sound', 'worker'];

export type OwnerMb = { owner: string; mb: number };

export type MemorySnapshot = {
  gpuMb: number;
  arraysMb: number;
  soundMb: number;
  workerMb: number;
  totalMb: number;
  top: OwnerMb[];
};

export type WorkerMemory = { bytes: number; top: OwnerMb[] };

type Hold = { owner: string; category: MemoryCategory; bytes: number; live: boolean; buffer: boolean };

const MB = 1024 * 1024;

export const JS_SLOT_BYTES = 8;
const TOP_OWNERS = 6;

function megabytes(bytes: number): number {
  return Math.round(bytes / MB);
}

const PICTURE_TYPES = ['HTMLCanvasElement', 'OffscreenCanvas', 'ImageBitmap', 'HTMLImageElement'];

function isPicture(thing: object): boolean {
  return PICTURE_TYPES.some((name) => {
    const type = (globalThis as Record<string, unknown>)[name];
    return typeof type === 'function' && thing instanceof type;
  });
}

function checkBytes(bytes: number, owner: string): void {
  if (!Number.isFinite(bytes) || bytes < 0) throw new Error(`Memory hold for ${owner} has no size: ${bytes} bytes`);
}

export class MemoryLedger {
  private readonly holds = new WeakMap<object, Hold>();
  private readonly owners = new Map<string, { category: MemoryCategory; bytes: number }>();
  private readonly collected = new FinalizationRegistry<Hold>((hold) => this.drop(hold));
  private readonly categoryBytes: Record<MemoryCategory, number> = { gpu: 0, arrays: 0, sound: 0, worker: 0 };
  private worker: WorkerMemory = { bytes: 0, top: [] };
  private heldBufferBytes = 0;
  private highest: MemorySnapshot = this.snapshot();
  private highestBytes = 0;
  private things = 0;

  hold(owner: string, category: MemoryCategory, thing: object, bytes: number): void {
    checkBytes(bytes, owner);
    if (this.holds.has(thing)) throw new Error(`Memory ledger already holds this ${owner} block; resize it instead`);
    const hold: Hold = { owner, category, bytes: 0, live: true, buffer: category === 'arrays' && !isPicture(thing) };
    this.holds.set(thing, hold);
    this.collected.register(thing, hold, hold);
    this.things++;
    this.move(hold, bytes);
  }

  isHeld(thing: object): boolean {
    return this.holds.has(thing);
  }

  release(thing: object): void {
    const hold = this.heldOf(thing);
    this.holds.delete(thing);
    this.collected.unregister(hold);
    this.drop(hold);
  }

  resize(thing: object, bytes: number): void {
    const hold = this.heldOf(thing);
    checkBytes(bytes, hold.owner);
    this.move(hold, bytes);
  }

  rename(thing: object, owner: string): void {
    const hold = this.heldOf(thing);
    const bytes = hold.bytes;
    this.move(hold, 0);
    hold.owner = owner;
    this.move(hold, bytes);
  }

  setWorker(worker: WorkerMemory): void {
    checkBytes(worker.bytes, 'the sim worker');
    this.categoryBytes.worker += worker.bytes - this.worker.bytes;
    this.worker = worker;
    this.notePeak();
  }

  ownerBytes(): ReadonlyMap<string, { category: MemoryCategory; bytes: number }> {
    return this.owners;
  }

  bufferMb(): number {
    return megabytes(this.heldBufferBytes);
  }

  count(): number {
    return this.things;
  }

  snapshot(): MemorySnapshot {
    const bytes = this.categoryBytes;
    const owners: OwnerMb[] = [...this.owners].map(([owner, held]) => ({ owner, mb: held.bytes / MB }));
    const top = [...owners, ...this.worker.top.map((t) => ({ owner: t.owner, mb: t.mb }))]
      .sort((a, b) => b.mb - a.mb)
      .slice(0, TOP_OWNERS)
      .map((t) => ({ owner: t.owner, mb: Math.round(t.mb) }));
    const total = bytes.gpu + bytes.arrays + bytes.sound + bytes.worker;
    return { gpuMb: megabytes(bytes.gpu), arraysMb: megabytes(bytes.arrays), soundMb: megabytes(bytes.sound), workerMb: megabytes(bytes.worker), totalMb: megabytes(total), top };
  }

  peak(): MemorySnapshot {
    return this.highest;
  }

  topOf(category: MemoryCategory): OwnerMb[] {
    const owners = [...this.owners].filter(([, held]) => held.category === category).map(([owner, held]) => ({ owner, mb: held.bytes / MB }));
    const extra = category === 'worker' ? this.worker.top : [];
    return [...owners, ...extra].sort((a, b) => b.mb - a.mb).slice(0, TOP_OWNERS).map((t) => ({ owner: t.owner, mb: Math.round(t.mb) }));
  }

  workerShare(): WorkerMemory {
    const owners = [...this.owners].filter(([, held]) => held.category === 'worker');
    const top = owners.map(([owner, held]) => ({ owner, mb: held.bytes / MB })).sort((a, b) => b.mb - a.mb).slice(0, TOP_OWNERS);
    return { bytes: this.categoryBytes.worker, top };
  }

  private heldOf(thing: object): Hold {
    const hold = this.holds.get(thing);
    if (!hold) throw new Error('Memory ledger was asked about a block it does not hold');
    return hold;
  }

  private drop(hold: Hold): void {
    if (!hold.live) return;
    this.move(hold, 0);
    hold.live = false;
    this.things--;
  }

  private move(hold: Hold, bytes: number): void {
    const delta = bytes - hold.bytes;
    hold.bytes = bytes;
    this.categoryBytes[hold.category] += delta;
    if (hold.buffer) this.heldBufferBytes += delta;
    const owner = this.owners.get(hold.owner) ?? { category: hold.category, bytes: 0 };
    owner.bytes += delta;
    if (owner.bytes <= 0) this.owners.delete(hold.owner);
    else this.owners.set(hold.owner, owner);
    if (delta > 0) this.notePeak();
  }

  private notePeak(): void {
    const bytes = this.categoryBytes;
    const total = bytes.gpu + bytes.arrays + bytes.sound + bytes.worker;
    if (total <= this.highestBytes) return;
    this.highestBytes = total;
    this.highest = this.snapshot();
  }
}

export const memory = new MemoryLedger();

export function holdArray(owner: string, array: ArrayBufferView): void {
  if (!memory.isHeld(array)) memory.hold(owner, 'arrays', array, array.byteLength);
}
