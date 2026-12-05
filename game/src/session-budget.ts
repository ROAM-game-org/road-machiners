import SONGS from './data/combat-songs.json';
import { CANVAS_SAMPLES, MEMORY_SHARES, MUSIC_TRACKS_IN_A_SWAP, SESSION_MARKS, SPOT_SHADOW_MAPS, tileLayersOf, type MemoryShare, type SessionMark, type SessionShape, type ShareTerm, type ShareUnit } from './data/perf';
import { MEMORY_CATEGORIES, type LedgerChange, type MemoryCategory, type MemoryLedger } from './memory-ledger';

export type SessionUnits = { tiles: number; tileLayers: number; corners: number; groundSide: number; screenPixels: number; samplePixels: number; shadowTexels: number; spotShadowMaps: number; songSeconds: number; musicTracks: number };

export type OwnerMb = { owner: string; mb: number };

export type FitRow = { mark: SessionMark; category: MemoryCategory; mb: number; budgetMb: number; top: OwnerMb[] };

export type LiveCategory = { bytes: number; owners: string[] };

export type OverrunKind = 'undeclared' | 'over' | 'outside' | 'order';

export type Overrun = { kind: OverrunKind; owner: string; mb: number; shareMb?: number; mark: string };

const MB = 1024 * 1024;
const FIT_TOP = 3;

export function referencePixels(shape: SessionShape): number {
  const screen = shape.referenceScreen;
  const ratio = Math.min(screen.pixelRatio, shape.pixelRatioCap);
  return screen.width * screen.height * ratio * ratio;
}

export function unitsOf(shape: SessionShape, mapSide: number, groundSide: number, longestSongS: number, screenPixels = referencePixels(shape)): SessionUnits {
  return {
    tiles: mapSide * mapSide,
    tileLayers: mapSide * mapSide * tileLayersOf(shape),
    corners: (mapSide + 1) * (mapSide + 1),
    groundSide,
    screenPixels,
    samplePixels: screenPixels * (shape.multisample ? CANVAS_SAMPLES : 1),
    shadowTexels: shape.shadowCap * shape.shadowCap,
    spotShadowMaps: shape.spotShadows ? SPOT_SHADOW_MAPS : 0,
    songSeconds: shape.combatKit ? longestSongS : 0,
    musicTracks: shape.musicShelf ? MUSIC_TRACKS_IN_A_SWAP : 0,
  };
}

const UNIT_COUNTS: Record<ShareUnit, (units: SessionUnits) => number> = {
  tile: (units) => units.tiles,
  tileLayer: (units) => units.tileLayers,
  corner: (units) => units.corners,
  groundTexel: (units) => units.groundSide * units.groundSide,
  screenPixel: (units) => units.screenPixels,
  samplePixel: (units) => units.samplePixels,
  shadowTexel: (units) => units.shadowTexels,
  spotShadowMap: (units) => units.spotShadowMaps,
  songSecond: (units) => units.songSeconds,
  musicTrack: (units) => units.musicTracks,
  fixed: () => 1,
};

function termBytes(term: ShareTerm, units: SessionUnits): number {
  return term.bytes * UNIT_COUNTS[term.per](units);
}

export function shareOf(owner: string): MemoryShare | undefined {
  return Object.hasOwn(MEMORY_SHARES, owner) ? MEMORY_SHARES[owner] : undefined;
}

export function shareBytes(owner: string, units: SessionUnits): number {
  const share = shareOf(owner);
  if (!share) throw new Error(`${owner} has no memory share in MEMORY_SHARES`);
  const terms = [share, ...(share.also ?? [])];
  return Math.ceil(terms.reduce((sum, term) => sum + termBytes(term, units), 0));
}

export function markIndex(mark: SessionMark | 'end'): number {
  return mark === 'end' ? SESSION_MARKS.length : SESSION_MARKS.indexOf(mark);
}

export function spanHolds(share: MemoryShare, at: number): boolean {
  return markIndex(share.from) <= at && at <= markIndex(share.to);
}

export function liveAt(mark: SessionMark, units: SessionUnits): Map<MemoryCategory, LiveCategory> {
  const at = markIndex(mark);
  const live = new Map<MemoryCategory, LiveCategory>(MEMORY_CATEGORIES.map((category) => [category, { bytes: 0, owners: [] }]));
  for (const [owner, share] of Object.entries(MEMORY_SHARES)) {
    if (!spanHolds(share, at)) continue;
    const category = live.get(share.category)!;
    category.bytes += shareBytes(owner, units);
    category.owners.push(owner);
  }
  return live;
}

function topOf(owners: readonly string[], units: SessionUnits): OwnerMb[] {
  return owners
    .map((owner) => ({ owner, mb: shareBytes(owner, units) / MB }))
    .sort((a, b) => b.mb - a.mb)
    .slice(0, FIT_TOP);
}

export function fitOf(shape: SessionShape, units: SessionUnits): FitRow[] {
  return SESSION_MARKS.flatMap((mark) =>
    [...liveAt(mark, units)].map(([category, live]) => ({ mark, category, mb: live.bytes / MB, budgetMb: shape.budgetsMb[category], top: topOf(live.owners, units) })),
  );
}

export function declaredPeakMb(rows: readonly FitRow[]): number {
  const byMark = new Map<SessionMark, number>();
  for (const row of rows) byMark.set(row.mark, (byMark.get(row.mark) ?? 0) + row.mb);
  return Math.max(...byMark.values());
}

export function longestSong(): number {
  return Math.max(...Object.values(SONGS).map((song) => song.length));
}

const UPLOADING = 'uploading';
const RUNNING = markIndex('running');

function markOf(step: string): SessionMark | null {
  const mark = step.startsWith(`${UPLOADING} `) ? UPLOADING : step;
  return (SESSION_MARKS as readonly string[]).includes(mark) ? (mark as SessionMark) : null;
}

export class SessionBudget {
  private units: SessionUnits | null = null;
  private ledger: MemoryLedger | null = null;
  private stopWatching: (() => void) | null = null;
  private at = -1;
  private atName = '';
  private readonly found = new Map<string, Overrun>();

  open(_shape: SessionShape, units: SessionUnits, ledger: MemoryLedger): void {
    this.stopWatching?.();
    this.units = units;
    this.ledger = ledger;
    this.stopWatching = ledger.watch((change) => this.admit(change));
    this.checkHeld();
  }

  mark(step: string): void {
    const mark = markOf(step);
    if (mark === null) return this.unknownStep(step);
    const index = markIndex(mark);
    if (index < this.at) this.note({ kind: 'order', owner: step, mb: 0, mark: this.atName });
    if (index < this.at) return;
    this.at = index;
    this.atName = mark;
    this.checkHeld();
  }

  overruns(): readonly Overrun[] {
    return [...this.found.values()];
  }

  private unknownStep(step: string): void {
    if (this.at < RUNNING) this.note({ kind: 'order', owner: step, mb: 0, mark: this.atName });
  }

  private checkHeld(): void {
    for (const held of this.ledger?.owners() ?? []) this.admit({ kind: 'hold', ...held });
  }

  private admit(change: LedgerChange): void {
    const units = this.units;
    if (!units || change.bytes <= 0) return;
    const share = shareOf(change.owner);
    const mb = change.bytes / MB;
    const at = { owner: change.owner, mb, mark: this.atName };
    if (!share) return this.note({ kind: 'undeclared', ...at });
    const shareMb = shareBytes(change.owner, units) / MB;
    if (mb > shareMb) this.note({ kind: 'over', ...at, shareMb });
    if (!spanHolds(share, this.at)) this.note({ kind: 'outside', ...at });
  }

  private note(overrun: Overrun): void {
    const key = `${overrun.kind}|${overrun.owner}`;
    const known = this.found.get(key);
    if (known) known.mb = Math.max(known.mb, overrun.mb);
    else this.found.set(key, overrun);
  }
}

export type FrameGap = { ms: number; step: string; piece?: string };

type SlowPiece = { piece: string; ms: number };

export class FrameGaps {
  private last: number | null = null;
  private stepAtLast = '';
  private slowest: SlowPiece | null = null;
  private readonly byStep = new Map<string, FrameGap>();

  frame(now: number, visible: boolean, step: string): void {
    if (!visible) return this.hide();
    if (this.last !== null) this.close(now - this.last);
    this.last = now;
    this.stepAtLast = step;
    this.slowest = null;
  }

  hide(): void {
    this.last = null;
    this.slowest = null;
  }

  piece(piece: string, ms: number): void {
    if (this.last !== null && ms > (this.slowest?.ms ?? -1)) this.slowest = { piece, ms };
  }

  longest(): FrameGap | null {
    return this.steps()[0] ?? null;
  }

  steps(): FrameGap[] {
    return [...this.byStep.values()].sort((a, b) => b.ms - a.ms);
  }

  private close(ms: number): void {
    const gap: FrameGap = { ms: Math.round(ms), step: this.stepAtLast, ...(this.slowest && { piece: this.slowest.piece }) };
    const known = this.byStep.get(gap.step);
    if (!known || gap.ms > known.ms) this.byStep.set(gap.step, gap);
  }
}

export const session = new SessionBudget();
