import type { DriveSnapshot } from "../phys/drive";
import type { PlanFrames } from "../phys/plan";
import type { PreviewRequest, PreviewResponse, SentObstacles } from "../phys/turn";
import { holdArray, memory } from "../memory-ledger";
import { mergePerf } from "../perf";
import { PAL } from "../render/palette";
import { orderThrottle, playerOrder } from "../sim/steering";
import type { Vehicle, World } from "../sim/types";
import type { Vec } from "../sim/vec";
import { currentQuestLanguage } from "../sim/quests";
import type { PackedTerrain } from "../sim/terrain";
import { reportError } from "./crash";
import { workerError, type SimWorker } from "./shared-sim-worker";

export function throttleColor(world: World, me: Vehicle, p: Vec): number {
  return PAL.throttle[orderThrottle(me, playerOrder(world, me, p, false))];
}

export function firstTurnColor(world: World, me: Vehicle): number {
  const order = me.order;
  if (!order || order.kind === "brake") return PAL.plan;
  return order.kind === "through" || order.pace !== undefined ? PAL.throttle[orderThrottle(me, order)] : PAL.plan;
}

type Latest = { world: World; ready: PlanFrames | null };

export class PlanPreparation {
  private latest: Latest | null = null;

  constructor(private readonly sim: SimWorker) {}

  request(world: World, drive: DriveSnapshot, meId: string): void {
    const latest: Latest = { world, ready: null };
    this.latest = latest;
    holdArray("phys.snapshot", drive.snapshot);
    const letGo = () => {
      if (memory.isHeld(drive.snapshot)) memory.release(drive.snapshot);
    };
    this.sim.submit({
      lane: "preview",
      terrain: world.terrain,
      build: (id, obstacles, terrain) => previewRequest({ world, drive, meId }, id, obstacles, terrain),
      answer: (response) => {
        letGo();
        if ("preview" in response) this.receive(latest, response);
      },
      fail: (message) => {
        letGo();
        reportError(workerError(message));
      },
      dropped: letGo,
    });
  }

  take(world: World): PlanFrames | null {
    const latest = this.latest;
    if (latest?.world !== world || !latest.ready) return null;
    this.latest = null;
    return latest.ready;
  }

  private receive(latest: Latest, response: PreviewAnswer): void {
    if (response.idle) mergePerf(response.idle);
    mergePerf(response.perf);
    if (this.latest === latest) latest.ready = response.preview;
  }
}

type PreviewAnswer = Extract<PreviewResponse, { preview: unknown }>;

function previewRequest(wanted: { world: World; drive: DriveSnapshot; meId: string }, id: number, obstacles: SentObstacles, terrain: PackedTerrain | null): { request: PreviewRequest; transfer: Transferable[] } {
  const { terrain: _terrain, ...state } = wanted.world;
  const snapshot = wanted.drive.snapshot.slice();
  const request = {
    kind: "preview" as const,
    id,
    ...obstacles.split(state),
    drive: { ...wanted.drive, snapshot },
    meId: wanted.meId,
    questLanguage: currentQuestLanguage(),
    terrain,
  };
  return { request, transfer: [snapshot.buffer] };
}
