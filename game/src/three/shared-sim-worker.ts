import { postLabel, SentObstacles, terrainBytes, type IdleFailure, type PreviewRequest, type PreviewResponse, type TerrainReady, type TerrainRequest, type TurnRequest, type TurnResponse } from "../phys/turn";
import { timed } from "../perf";
import { memory } from "../memory-ledger";
import { packedBuffers, packTerrain, type PackedTerrain } from "../sim/terrain";
import type { World } from "../sim/types";
import { noteError, reportError } from "./crash";
import { WorkerLoad, workerFailure } from "./worker-load";

export type SimLane = "turn" | "preview";
export type SimRequest = TurnRequest | PreviewRequest;
export type SimAnswer = Exclude<TurnResponse | PreviewResponse, IdleFailure | TerrainReady | { error: string }>;

export type SimJob = {
  lane: SimLane;
  terrain: World["terrain"];
  build: (id: number, obstacles: SentObstacles, terrain: PackedTerrain | null) => { request: SimRequest; transfer: Transferable[] };
  answer: (response: SimAnswer) => void;
  fail: (message: string) => void;
  dropped?: () => void;
};

export function workerErrorHead(workerStack: string): { name: string | null; message: string } {
  const head = workerStack.split("\n")[0];
  const named = /^(\w*Error): (.*)$/.exec(head);
  return named ? { name: named[1], message: named[2] } : { name: null, message: head };
}

export function workerError(workerStack: string): Error {
  const { name, message } = workerErrorHead(workerStack);
  const error = new Error(message);
  if (name) error.name = name;
  error.stack = workerStack;
  return error;
}

function isTerrainReady(response: object): response is TerrainReady {
  return "terrainReady" in response;
}

function isIdleFailure(response: object): response is IdleFailure {
  return "idleError" in response;
}

const LANES_IN_ORDER: readonly SimLane[] = ["preview", "turn"];

function startWorker(): Worker {
  return new Worker(new URL("../phys/turn-worker.ts", import.meta.url), { type: "module" });
}

export class SimWorker {
  private readonly load = new WorkerLoad("sim worker");
  private readonly obstacles = new SentObstacles();
  private worker: Worker | null = null;
  private terrainSent: World["terrain"] | null = null;
  private terrainReady: (() => void) | null = null;
  private serial = 0;
  private lastLane: SimLane | null = null;
  private running: { id: number; job: SimJob } | null = null;
  private readonly waiting = new Map<SimLane, SimJob>();

  constructor(private readonly makeWorker: () => Worker = startWorker) {}

  sendTerrain(terrain: World["terrain"], onReady: () => void): void {
    if (!this.canStart()) return;
    const worker = this.ensureWorker();
    this.terrainReady = onReady;
    const packed = packTerrain(terrain);
    worker.postMessage({ kind: "terrain", terrain: packed } satisfies TerrainRequest, packedBuffers(packed));
    this.terrainSent = terrain;
  }

  submit(job: SimJob): void {
    if (this.load.gaveUp) return job.dropped?.();
    this.waiting.get(job.lane)?.dropped?.();
    this.waiting.set(job.lane, job);
    this.pump();
  }

  isIdle(): boolean {
    return this.running === null && this.waiting.size === 0 && this.canStart();
  }

  private canStart(): boolean {
    return !this.load.gaveUp && !this.load.waiting;
  }

  private ensureWorker(): Worker {
    this.worker ??= this.createWorker();
    return this.worker;
  }

  private nextJob(): SimJob | null {
    const lane = LANES_IN_ORDER.find((candidate) => this.waiting.has(candidate) && candidate !== this.lastLane) ?? LANES_IN_ORDER.find((candidate) => this.waiting.has(candidate));
    if (!lane) return null;
    const job = this.waiting.get(lane) ?? null;
    this.waiting.delete(lane);
    return job;
  }

  private pump(): void {
    if (this.running || !this.canStart()) return;
    const job = this.nextJob();
    if (!job) return;
    try {
      this.post(job);
    } catch (error) {
      this.running = null;
      job.fail(error instanceof Error ? error.message : String(error));
      this.pump();
    }
  }

  private post(job: SimJob): void {
    const worker = this.ensureWorker();
    const id = ++this.serial;
    const packed = this.terrainSent === job.terrain ? null : packTerrain(job.terrain);
    if (!memory.isHeld(job.terrain)) memory.hold("page.terrain", "arrays", job.terrain, terrainBytes(job.terrain));
    const { request, transfer } = timed(`send-${job.lane}-split`, () => job.build(id, this.obstacles, packed));
    const sent = [...transfer, ...(packed ? packedBuffers(packed) : [])];
    timed(postLabel(`send-${job.lane}-post`, request), () => worker.postMessage(request, sent));
    this.terrainSent = job.terrain;
    this.running = { id, job };
    this.lastLane = job.lane;
  }

  private createWorker(): Worker {
    const worker = this.makeWorker();
    worker.onmessage = (event: MessageEvent<TurnResponse | PreviewResponse>) => {
      if (worker === this.worker) this.receive(event.data);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      if (worker === this.worker) this.failWorker(event);
    };
    worker.onmessageerror = () => {
      if (worker === this.worker) this.failRunning("Could not read sim worker response");
    };
    return worker;
  }

  private receive(response: TurnResponse | PreviewResponse): void {
    if (isTerrainReady(response)) return this.settleTerrain();
    if (isIdleFailure(response)) return noteError(workerError(response.idleError));
    const running = this.running;
    if (running?.id !== response.id) return;
    this.load.loaded();
    this.running = null;
    if ("error" in response) running.job.fail(response.error);
    else this.settle(running.job, response);
    this.pump();
  }

  private settle(job: SimJob, response: SimAnswer): void {
    if ("memory" in response && response.memory) memory.setWorker(response.memory);
    job.answer(response);
  }

  private settleTerrain(): void {
    this.terrainReady?.();
    this.terrainReady = null;
  }

  private failWorker(event: ErrorEvent): void {
    if (this.load.failed(event, () => this.pump())) return this.dropWorker();
    this.failRunning(workerFailure("Sim worker", event));
  }

  private failRunning(message: string): void {
    const running = this.running;
    this.running = null;
    if (running) running.job.fail(message);
    else reportError(new Error(message));
    this.pump();
  }

  private dropWorker(): void {
    this.worker?.terminate();
    this.worker = null;
    this.terrainSent = null;
    this.obstacles.forget();
    const lost = this.running?.job;
    this.running = null;
    if (lost) this.requeue(lost);
    if (this.load.gaveUp) this.dropWaiting();
  }

  private requeue(lost: SimJob): void {
    if (this.waiting.has(lost.lane)) return lost.dropped?.();
    this.waiting.set(lost.lane, lost);
  }

  private dropWaiting(): void {
    const jobs = [...this.waiting.values()];
    this.waiting.clear();
    for (const job of jobs) job.dropped?.();
  }
}
