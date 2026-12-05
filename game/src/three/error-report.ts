import { CONFIG, ERROR_REPORT_BUILD, GAME_VERSION } from '../config';
import type { DriveSnapshot } from '../phys/drive';
import type { World } from '../sim/types';
import { saveOf } from './save';
import { desktopHost, type SaveSlots } from './save-db';
import { autosaveOf, autosaveSlot, listSaves, type SlotId } from './save-slots';
import { noteError } from './crash';
import { TurnFailure } from './travel';
import { uiSize } from '../ui/ui-size';
import type { FramePaceSummary, PaceSlice } from './frame-pace';
import { memory, type MemorySnapshot } from '../memory-ledger';
import type { ReportStart } from './start-shape';

export type GraphicsFacts = { renderer: string; drawn: { width: number; height: number }; renderScale: number; autoScale: number; frames: FramePaceSummary; timeline: PaceSlice[] };

export type ReportContext = {
  build: string;
  version: string;
  userAgent: string;
  language: string;
  host: 'web' | 'desktop';
  screen: { width: number; height: number; pixelRatio: number; uiSize: number };
  graphics: GraphicsFacts | null;
  memory: HeldSnapshot;
  turn: number | null;
  log: string[];
  world: object | null;
  autosave: string | null;
  autosaveIsWorld: boolean;
  start?: ReportStart;
};

export type HeldSnapshot = MemorySnapshot & { peakMb: number };

export type ErrorReport = ReportContext & {
  error: { name: string; message: string; stack: string };
  drive: (Omit<DriveSnapshot, 'snapshot'> & { snapshot: string }) | null;
};

export type ReportSource = { world: () => World; log: () => string[] };

type Post = (url: string, init: RequestInit) => Promise<Response>;

type LiveGame = Pick<ReportContext, 'turn' | 'log' | 'world'> & { worldTurn: number | null };

const NO_GAME: LiveGame = { turn: null, log: [], world: null, worldTurn: null };

export class GameContext {
  private source: ReportSource | null = null;
  private slots: SaveSlots | null = null;
  private graphics: (() => GraphicsFacts) | null = null;
  private runId: string | null = null;
  private start: ReportStart | null = null;

  constructor(
    private readonly build: string,
    private readonly version: string,
    private readonly onCaptureFailure: (err: unknown) => void,
  ) {}

  watchSaves(slots: SaveSlots): void {
    this.slots = slots;
  }

  watchRun(runId: string): void {
    this.runId = runId;
  }

  autosaveSlot(): SlotId | null {
    if (this.runId !== null) return autosaveSlot('auto', this.runId);
    const newest = this.slots ? listSaves(this.slots, CONFIG.saveSlots).find((info) => autosaveOf(info.slot)?.kind === 'auto') : undefined;
    return newest?.slot ?? null;
  }

  watchStart(start: ReportStart): void {
    this.start = start;
  }

  watchGraphics(source: () => GraphicsFacts): void {
    this.graphics = source;
  }

  watch(source: ReportSource): void {
    this.source = source;
  }

  capture(): ReportContext {
    const { worldTurn, ...game } = this.liveGame();
    const autosave = this.autosaveOf();
    const autosaveIsWorld = autosave !== null && worldTurn !== null && autosaveTurn(this.slots, this.autosaveSlot()) === worldTurn;
    return { ...this.head(), ...game, autosave: autosaveIsWorld ? null : autosave, autosaveIsWorld };
  }

  private head() {
    return {
      build: this.build,
      version: this.version,
      userAgent: navigator.userAgent,
      language: document.documentElement.lang,
      host: desktopHost(window) === null ? 'web' as const : 'desktop' as const,
      graphics: this.graphicsFacts(),
      memory: { ...memory.snapshot(), peakMb: memory.peak().totalMb },
      screen: { width: window.innerWidth, height: window.innerHeight, pixelRatio: window.devicePixelRatio, uiSize: uiSize().applied() },
      ...(this.start && { start: this.start }),
    };
  }

  private graphicsFacts(): GraphicsFacts | null {
    if (!this.graphics) return null;
    try {
      return this.graphics();
    } catch (err) {
      this.onCaptureFailure(err);
      return null;
    }
  }

  private autosaveOf(): string | null {
    const slot = this.autosaveSlot();
    return slot !== null && this.slots?.has(slot) ? JSON.stringify(this.slots.get(slot)) : null;
  }

  private liveGame(): LiveGame {
    if (!this.source) return NO_GAME;
    try {
      const world = this.source.world();
      return { turn: world.turn, log: this.source.log(), world: saveOf(world), worldTurn: world.turn };
    } catch (err) {
      this.onCaptureFailure(err);
      return NO_GAME;
    }
  }
}

export const gameContext = new GameContext(ERROR_REPORT_BUILD, GAME_VERSION, noteError);

function autosaveTurn(slots: SaveSlots | null, autosave: SlotId | null): number | null {
  if (!slots || autosave === null) return null;
  const info = listSaves(slots, CONFIG.saveSlots).find((slot) => slot.slot === autosave);
  return info ? info.turn : null;
}

export class ErrorReporter {
  private readonly sent = new Set<string>();

  constructor(
    private readonly url: string,
    private readonly context: GameContext,
    private readonly post: Post = (url, init) => fetch(url, init),
  ) {}

  report(err: unknown): Promise<void> {
    const error = describeError(err);
    const key = `${error.name}: ${error.message}`;
    if (this.sent.has(key)) return Promise.resolve();
    this.sent.add(key);
    return this.send(err, error).catch((failure: unknown) => console.warn('Error report not sent:', failure));
  }

  private async send(err: unknown, error: ErrorReport['error']): Promise<void> {
    const report: ErrorReport = { ...this.context.capture(), error, drive: driveOf(err) };
    const body = await gzip(JSON.stringify(report));
    const response = await this.post(this.url, { method: 'POST', headers: { 'content-type': 'application/gzip' }, body });
    if (!response.ok) throw new Error(`the error endpoint answered ${response.status}`);
  }
}

function driveOf(err: unknown): ErrorReport['drive'] {
  return err instanceof TurnFailure ? encodeDrive(err.drive) : null;
}

function describeError(err: unknown): ErrorReport['error'] {
  if (err instanceof Error) return { name: err.name, message: err.message, stack: err.stack ?? '' };
  return { name: 'NonError', message: String(err), stack: '' };
}

function encodeDrive(drive: DriveSnapshot): NonNullable<ErrorReport['drive']> {
  const { snapshot, ...handles } = drive;
  return { ...handles, snapshot: toBase64(snapshot) };
}

const BASE64_SLICE = 0x8000;

function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += BASE64_SLICE) text += String.fromCharCode(...bytes.subarray(i, i + BASE64_SLICE));
  return btoa(text);
}

export async function gzip(text: string): Promise<Blob> {
  return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
}
