import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ObstacleSync, PreviewRequest, SentObstacles, TurnRequest } from "../phys/turn";
import type { PackedTerrain } from "../sim/terrain";
import { emptyWorld } from "../sim/testkit";
import type { World } from "../sim/types";
import { memory } from "../memory-ledger";
import { noteError, reportError } from "./crash";
import { SimWorker, type SimJob, type SimLane } from "./shared-sim-worker";

vi.mock("./crash", () => ({ reportError: vi.fn(), noteError: vi.fn() }));

type Posted = { kind: string; id: number; obstacles: ObstacleSync; terrain: PackedTerrain | null };

class FakeWorker {
  posted: Posted[] = [];
  terminated = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  postMessage(message: Posted): void {
    this.posted.push(message);
  }
  terminate(): void {
    this.terminated = true;
  }
  reply(data: object): void {
    this.onmessage?.({ data } as MessageEvent);
  }
  answer(index = this.posted.length - 1): void {
    const { kind, id } = this.posted[index];
    this.reply(kind === "turn" ? { id, turn: {}, obstacles: { kind: "same" }, perf: {}, sentAt: 0 } : { id, preview: {}, perf: {} });
  }
}

const noScript = { message: "", preventDefault() {} } as ErrorEvent;

let workers: FakeWorker[];
let sim: SimWorker;
let world: World;
let log: string[];

function latest(): FakeWorker {
  return workers[workers.length - 1];
}

function job(lane: SimLane, name: string, from: World = world): SimJob {
  const { terrain, ...state } = from;
  return {
    lane,
    terrain,
    build: (id: number, obstacles: SentObstacles, packed: PackedTerrain | null) => ({
      request: { kind: lane, id, ...obstacles.split(state), terrain: packed } as unknown as TurnRequest | PreviewRequest,
      transfer: [],
    }),
    answer: () => void log.push(`${name} answered`),
    fail: (message: string) => void log.push(`${name} failed: ${message}`),
    dropped: () => void log.push(`${name} dropped`),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(reportError).mockClear();
  vi.mocked(noteError).mockClear();
  workers = [];
  log = [];
  world = emptyWorld();
  sim = new SimWorker(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker as unknown as Worker;
  });
});
afterEach(() => {
  vi.useRealTimers();
});

it("runs turns and previews in one worker and builds one more only for a restart", () => {
  sim.submit(job("turn", "turn"));
  sim.submit(job("preview", "preview"));
  latest().answer();
  latest().answer();
  expect(workers).toHaveLength(1);
  expect(latest().posted.map((p) => p.kind)).toEqual(["turn", "preview"]);
  sim.submit(job("turn", "next"));
  latest().onerror?.(noScript);
  vi.advanceTimersByTime(500);
  expect(workers).toHaveLength(2);
  expect(workers[0].terminated).toBe(true);
});

it("sends a waiting preview before a waiting turn and keeps only the newest job of each lane", () => {
  sim.submit(job("turn", "turn 1"));
  sim.submit(job("turn", "turn 2"));
  sim.submit(job("turn", "turn 3"));
  sim.submit(job("preview", "preview 1"));
  sim.submit(job("preview", "preview 2"));
  const worker = latest();
  expect(worker.posted).toHaveLength(1);
  worker.answer();
  expect(worker.posted.map((p) => p.kind)).toEqual(["turn", "preview"]);
  worker.answer();
  expect(worker.posted.map((p) => p.kind)).toEqual(["turn", "preview", "turn"]);
  worker.answer();
  expect(log).toEqual(["turn 2 dropped", "preview 1 dropped", "turn 1 answered", "preview 2 answered", "turn 3 answered"]);
});

it("splits obstacles against one record, so a turn after a preview of the same world sends no list", () => {
  sim.submit(job("preview", "preview"));
  latest().answer();
  sim.submit(job("turn", "turn"));
  expect(latest().posted.map((p) => p.obstacles.kind)).toEqual(["full", "same"]);
});

it("sends the terrain with the first job only, and again to a restarted worker", () => {
  sim.submit(job("preview", "preview"));
  latest().answer();
  sim.submit(job("turn", "turn"));
  expect(latest().posted.map((p) => p.terrain !== null)).toEqual([true, false]);
  latest().onerror?.(noScript);
  vi.advanceTimersByTime(500);
  expect(latest().posted.map((p) => [p.terrain !== null, p.obstacles.kind])).toEqual([[true, "full"]]);
});

it("re-queues the lost job of each lane on a restart and sends the preview first", () => {
  sim.submit(job("turn", "turn"));
  sim.submit(job("preview", "preview"));
  latest().onerror?.(noScript);
  expect(log).toEqual([]);
  vi.advanceTimersByTime(500);
  latest().answer();
  latest().answer();
  expect(latest().posted.map((p) => p.kind)).toEqual(["preview", "turn"]);
  expect(log).toEqual(["preview answered", "turn answered"]);
  expect(reportError).not.toHaveBeenCalled();
});

it("drops a lost job when its lane already waits on a newer one", () => {
  sim.submit(job("turn", "old"));
  sim.submit(job("turn", "new"));
  latest().onerror?.(noScript);
  vi.advanceTimersByTime(500);
  latest().answer();
  expect(latest().posted).toHaveLength(1);
  expect(log).toEqual(["old dropped", "new answered"]);
});

it("fails the running job on a worker error and sends the next job", () => {
  sim.submit(job("turn", "turn"));
  sim.submit(job("preview", "preview"));
  latest().onerror?.({ message: "boom", preventDefault() {} } as ErrorEvent);
  expect(log).toEqual(["turn failed: Sim worker failed: boom"]);
  expect(latest().posted.map((p) => p.kind)).toEqual(["turn", "preview"]);
});

it("fails a job the worker answered with an error, by its stack", () => {
  sim.submit(job("turn", "turn"));
  latest().reply({ id: latest().posted[0].id, error: "Error: physics failed\n    at step" });
  expect(log).toEqual(["turn failed: Error: physics failed\n    at step"]);
});

it("fails the running job when its answer cannot be read", () => {
  sim.submit(job("preview", "preview"));
  latest().onmessageerror?.();
  expect(log).toEqual(["preview failed: Could not read sim worker response"]);
});

it("notes idle failures and calls back once when the route ground is ready, keeping the running job", () => {
  const ready = vi.fn();
  sim.sendTerrain(world.terrain, ready);
  sim.submit(job("turn", "turn"));
  latest().reply({ idleError: "Error: idle cells broke" });
  latest().reply({ terrainReady: true });
  latest().reply({ terrainReady: true });
  expect(ready).toHaveBeenCalledOnce();
  expect(noteError).toHaveBeenCalledOnce();
  expect(latest().posted.map((p) => [p.kind, p.terrain !== null])).toEqual([["terrain", true], ["turn", false]]);
  latest().answer();
  expect(log).toEqual(["turn answered"]);
});

it("is idle only with no job running or waiting", () => {
  expect(sim.isIdle()).toBe(true);
  sim.submit(job("turn", "turn"));
  expect(sim.isIdle()).toBe(false);
  latest().answer();
  expect(sim.isIdle()).toBe(true);
});

it("gives up after the download tries with one download failure, drops its jobs and posts nothing more", () => {
  sim.submit(job("turn", "turn"));
  for (let i = 0; i < 6; i++) {
    latest().onerror?.(noScript);
    vi.advanceTimersByTime(4000);
  }
  expect(reportError).toHaveBeenCalledOnce();
  const error = vi.mocked(reportError).mock.calls[0][0] as Error;
  expect(error.name).toBe("DownloadFailed");
  expect(error.message).toContain("sim worker");
  expect(log).toEqual(["turn dropped"]);
  sim.submit(job("preview", "preview"));
  expect(workers).toHaveLength(6);
  expect(log).toEqual(["turn dropped", "preview dropped"]);
  expect(sim.isIdle()).toBe(false);
});

it("passes the memory the sim worker reports to the page ledger and holds the page terrain once", () => {
  sim.submit(job("turn", "turn"));
  const id = latest().posted[0].id;
  latest().reply({ id, turn: {}, obstacles: { kind: "same" }, perf: {}, memory: { bytes: 3 * 1024 * 1024, owners: [{ owner: "worker.nav", bytes: 3 * 1024 * 1024 }] }, sentAt: 0 });
  sim.submit(job("turn", "next"));

  expect(memory.snapshot().workerMb).toBe(3);
  expect(memory.isHeld(world.terrain)).toBe(true);
  expect(memory.ownerBytes().get("page.terrain")?.bytes).toBe((world.terrain.heights.length + world.terrain.types.length) * 8);
});

it("runs a waiting turn after one preview even when a newer preview waits", () => {
  sim.submit(job("preview", "preview 1"));
  sim.submit(job("turn", "turn"));
  sim.submit(job("preview", "preview 2"));
  latest().answer();
  expect(latest().posted.map((p) => p.kind)).toEqual(["preview", "turn"]);
  latest().answer();
  expect(latest().posted.map((p) => p.kind)).toEqual(["preview", "turn", "preview"]);
});

it("fails a job whose request cannot be built instead of leaving it unsettled", () => {
  const broken = job("turn", "broken");
  broken.build = () => {
    throw new Error("cannot clone");
  };
  sim.submit(broken);
  sim.submit(job("turn", "next"));
  expect(log).toEqual(["broken failed: cannot clone"]);
  expect(latest().posted.map((p) => p.kind)).toEqual(["turn"]);
});
