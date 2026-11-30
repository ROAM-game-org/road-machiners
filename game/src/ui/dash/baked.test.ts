import { existsSync, readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sourceHash } from "../../../tools/hud-bake/source-hash.mjs";
import { BakedPart, artSet, bakeView, pickScale, homography, mapPoint, warpTransform, type BakedMeta, type Quad } from "./baked";

const BOXES = new URL("./baked/", import.meta.url);
const PICTURES = new URL("../../../public/hud/baked/", import.meta.url);
const files = readdirSync(BOXES).filter((f) => f.endsWith(".json"));

const read = (file: string): BakedMeta => JSON.parse(readFileSync(new URL(file, BOXES), "utf8")) as BakedMeta;

describe("baked HUD parts", () => {
  it("were baked from the current bake sources. Run npm run hud-bake when this fails.", () => {
    const current = sourceHash();
    expect(files.filter((f) => read(f).source !== current)).toEqual([]);
  });

  it("crop each weapons slot sprite tight around its plate, so no housing edge rides in the sprite", () => {
    const MARGIN = 8;
    for (const view of ["desktop", "flat"]) {
      const meta = read(`weapons.${view}.json`);
      for (const i of [0, 1, 2, 3]) {
        const [cx0, cy0] = meta.sprites[`slot${i}`].crop;
        const quad = meta.zones[`slot${i}`].quad;
        expect(Math.min(...quad.map((p) => p[0])) - cx0).toBeLessThanOrEqual(MARGIN);
        expect(Math.min(...quad.map((p) => p[1])) - cy0).toBeLessThanOrEqual(MARGIN);
      }
    }
  });

  it("have every picture their box data names", () => {
    const missing = files.flatMap((file) => {
      const [part, view] = file.split(".");
      const meta = read(file);
      const names = ["housing", ...Object.values(meta.sprites).flatMap((s) => s.frames)];
      return names.flatMap((name) => meta.scales.map((s) => `${part}/${view}/${name}@${s}x.webp`)).filter((p) => !existsSync(new URL(p, PICTURES)));
    });
    expect(missing).toEqual([]);
  });

  it("bake both views of every part", () => {
    const parts = new Set(files.map((f) => f.split(".")[0]));
    for (const part of parts) expect([`${part}.desktop.json`, `${part}.flat.json`].every((f) => files.includes(f))).toBe(true);
  });

  it("use the desktop view only on wide layers", () => {
    expect(bakeView({ width: 1280, height: 720 }, 1.6)).toBe("desktop");
    expect(bakeView({ width: 1024, height: 768 }, 1.6)).toBe("flat");
    expect(bakeView({ width: 600, height: 1024 }, 1.6)).toBe("flat");
  });
});

const TILTED: Quad = [[63.15, 97.12], [1073.35, 97.12], [1071.9, 286.4], [64.2, 287.1]];

describe("warp", () => {
  it("lands each corner of the box on its quad corner", () => {
    const m = homography(1008, 187, TILTED);
    const corners = [[0, 0], [1008, 0], [1008, 187], [0, 187]] as const;
    corners.forEach(([x, y], i) => {
      const [px, py] = mapPoint(m, x, y);
      expect(Math.abs(px - TILTED[i][0])).toBeLessThan(0.01);
      expect(Math.abs(py - TILTED[i][1])).toBeLessThan(0.01);
    });
  });

  it("writes the same matrix as a css matrix3d in column order", () => {
    const m = homography(10, 10, [[0, 0], [20, 0], [20, 20], [0, 20]]);
    expect(warpTransform(10, 10, [[0, 0], [20, 0], [20, 20], [0, 20]])).toBe(`matrix3d(${m[0]},${m[3]},0,${m[6]},${m[1]},${m[4]},0,${m[7]},0,0,1,0,${m[2]},${m[5]},0,1)`);
    expect(m[0]).toBeCloseTo(2);
    expect(m[4]).toBeCloseTo(2);
  });
});

describe("baked art in CSS variables", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("resolves each picture against the page, since a stylesheet in assets/ would resolve a relative one against itself", () => {
    vi.stubGlobal("document", { baseURI: "https://play.test/dev/index.html" });
    expect(artSet([1, 2], (s) => `hud/baked/pieces/desktop/slate@${s}x.webp`, { hashes: {}, base: "./", dev: true })).toBe('image-set(url("https://play.test/dev/hud/baked/pieces/desktop/slate@1x.webp") 1x, url("https://play.test/dev/hud/baked/pieces/desktop/slate@2x.webp") 2x)');
  });
});

describe("baked part zones", () => {
  const fakeNode = () => ({ classList: { add: () => {} }, remove: vi.fn() }) as unknown as HTMLElement;

  function part() {
    const root = { append: vi.fn() };
    const laid: number[] = [];
    const placed: { node: HTMLElement; zone: string }[] = [];
    const baked = Object.assign(Object.create(BakedPart.prototype), { root, placed, zoneOf: () => ({}), layout: () => laid.push(placed.length) }) as BakedPart;
    return { baked, laid, placed };
  }

  it("lays out when a zone is added and when it is removed", () => {
    const { baked, laid } = part();
    const node = fakeNode();
    baked.zone(node, "slot0");
    baked.unzone(node);
    expect(laid).toEqual([1, 0]);
  });

  it("keeps exactly the live zone nodes in its placed list", () => {
    const { baked, placed } = part();
    const [a, b] = [fakeNode(), fakeNode()];
    baked.zone(a, "slot0");
    baked.zone(b, "slot1");
    baked.unzone(a);
    expect(placed.map((p) => p.node)).toEqual([b]);
    expect(a.remove).toHaveBeenCalledOnce();
    const c = fakeNode();
    baked.zone(c, "slot0");
    expect(placed.map((p) => p.node)).toEqual([b, c]);
  });
});

describe("key cap art preload", () => {
  const stubImage = (decode: () => Promise<void>) => {
    const requested: string[] = [];
    class FakeImage {
      decode = decode;
      set src(url: string) {
        requested.push(url);
      }
    }
    vi.stubGlobal("Image", FakeImage);
    vi.stubGlobal("window", { devicePixelRatio: 1 });
    vi.stubGlobal("document", { baseURI: "http://localhost/" });
    return requested;
  };

  afterEach(() => vi.unstubAllGlobals());

  it("starts one load for each key cap picture when the skin is painted", async () => {
    const requested = stubImage(() => Promise.resolve());
    const { paintSkin } = await import("./skin");
    paintSkin({ style: { setProperty: () => undefined } } as unknown as HTMLElement);
    for (const name of ["keycap-up", "keycap-down", "keycapLit-up", "keycapLit-down", "keycapRed-up", "keycapRed-down"]) {
      expect(requested.filter((url) => url.includes(`/${name}@`))).toHaveLength(1);
    }
  });

  it("keeps loading the other pictures when one fails to decode", async () => {
    const requested = stubImage(() => Promise.reject(new Error("bad image")));
    const { preloadPieceArt } = await import("./baked");
    await expect(preloadPieceArt(["keycap-up", "keycap-down"])).resolves.toBeUndefined();
    expect(requested).toHaveLength(2);
  });
});

describe("pickScale", () => {
  it("takes the smallest scale that covers the pixel ratio, else the largest", () => {
    expect(pickScale([1, 2, 3], 1)).toBe(1);
    expect(pickScale([1, 2, 3], 1.5)).toBe(2);
    expect(pickScale([1, 2, 3], 4)).toBe(3);
  });
});
