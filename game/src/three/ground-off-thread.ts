import { adoptGroundBake, groundBakeFits, type GroundBake, type GroundBakeRequest } from "../render/groundPaint";
import { packTypes, type Terrain } from "../sim/terrain";
import { reportError } from "./crash";
import { readGroundCache, writeGroundCache } from "./ground-cache";
import { groundSide } from "./render/terrain";
import { sessionTier } from "./memory-tier";
import { memory } from "../memory-ledger";
import { workerFailure } from "./worker-load";

export type GroundBaking = { baked: Promise<void>; keep: () => void };

export type GroundBakerParts = {
  openWorker: () => Worker | null;
  readCache: (key: string) => Promise<GroundBake | null>;
  writeCache: (key: string, bake: GroundBake) => Promise<unknown>;
  useCache: boolean;
};

const REAL_PARTS: GroundBakerParts = {
  openWorker,
  readCache: readGroundCache,
  writeCache: writeGroundCache,
  useCache: !import.meta.env.DEV,
};

export type BakeStep = (piece: string) => Promise<void>;

export function startGroundBaker(parts: GroundBakerParts = REAL_PARTS): (terrain: Terrain, key: string, step: BakeStep) => GroundBaking {
  return (terrain, key, step) => {
    const side = groundSide(terrain.size, sessionTier());
    const sideKey = `${key}|${side}`;
    let fresh: GroundBake | null = null;
    let kept = false;
    const writeFresh = (): void => {
      if (!fresh || kept) return;
      kept = true;
      const bake = fresh;
      fresh = null;
      void parts.writeCache(sideKey, bake).finally(() => memory.release(bake.pixels.buffer));
    };
    const adopt = (bake: GroundBake | null): void => {
      if (bake && groundBakeFits(terrain, side, bake)) adoptGroundBake(terrain, bake);
      else if (bake) reportError(new Error("The ground bake does not fit the map"));
    };
    const bakeInWorker = async (): Promise<void> => {
      await step('baking the ground');
      return new Promise((resolve) => {
        const worker = parts.openWorker();
        if (!worker) return resolve();
        memory.hold("worker.bake", "worker", worker, bakeWorkerBytes(side));
        let finished = false;
        const finish = (bake: GroundBake | null): void => {
          if (finished) return;
          finished = true;
          worker.terminate();
          memory.release(worker);
          if (bake) memory.hold("ground.bake.unsaved", "arrays", bake.pixels.buffer, bake.pixels.byteLength);
          fresh = bake;
          adopt(bake);
          resolve();
        };
        worker.onmessage = ({ data }: MessageEvent<GroundBake>) => finish(data);
        worker.onerror = (event) => {
          event.preventDefault();
          reportError(new Error(workerFailure("Ground worker", event)));
          finish(null);
        };
        worker.onmessageerror = () => {
          reportError(new Error("Could not read the ground worker response"));
          finish(null);
        };
        const types = packTypes(terrain.types);
        worker.postMessage({ size: terrain.size, atlas: terrain.atlas, types, side } satisfies GroundBakeRequest, [types.buffer as ArrayBuffer]);
      });
    };
    const readCached = async (): Promise<GroundBake | null> => {
      if (!parts.useCache) return null;
      await step('reading the ground cache');
      return parts.readCache(sideKey).catch(() => null);
    };
    const baked = readCached().then((hit) => {
      if (hit && groundBakeFits(terrain, side, hit)) return adopt(hit);
      return bakeInWorker();
    });
    return { baked, keep: writeFresh };
  };
}

const BAKE_COPIES = 2;

export function bakeWorkerBytes(side: number): number {
  return side * side * 4 * BAKE_COPIES;
}

function openWorker(): Worker | null {
  try {
    return new Worker(new URL("./render/ground-worker.ts", import.meta.url), { type: "module" });
  } catch (err) {
    reportError(err);
    return null;
  }
}
