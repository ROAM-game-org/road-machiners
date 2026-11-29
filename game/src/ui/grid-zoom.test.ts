import { describe, expect, it } from "vitest";
import { WORLD_MAP } from "../data/minimap";
import { GridZoom, anchored, centerOf } from "./grid-zoom";

const pad = { x: 10, y: 10 };
const viewport = { width: 200, height: 400 };

describe("anchored", () => {
  it("keeps the grid point under the anchor still", () => {
    const scroll = { x: 30, y: 50 };
    const point = { x: 80, y: 120 };
    const after = anchored(2, point, scroll, pad);
    const gridBefore = { x: scroll.x + point.x - pad.x, y: scroll.y + point.y - pad.y };
    const gridAfter = { x: after.x + point.x - pad.x, y: after.y + point.y - pad.y };
    expect(gridAfter.x).toBeCloseTo(gridBefore.x * 2);
    expect(gridAfter.y).toBeCloseTo(gridBefore.y * 2);
  });

  it("refuses non-finite input", () => {
    expect(() => anchored(Number.NaN, { x: 0, y: 0 }, { x: 0, y: 0 }, pad)).toThrow();
    expect(() => anchored(2, { x: Number.NaN, y: 0 }, { x: 0, y: 0 }, pad)).toThrow();
  });
});

describe("GridZoom", () => {
  function fitted(): GridZoom {
    const zoom = new GridZoom();
    zoom.refit(30, viewport, { x: 0, y: 0 }, pad);
    return zoom;
  }

  it("steps around the center of the screen", () => {
    const zoom = fitted();
    const scroll = zoom.zoomAt(WORLD_MAP.buttonStep, centerOf(viewport), { x: 0, y: 0 }, pad);
    expect(zoom.magnify).toBe(2);
    expect(scroll.x).toBeCloseTo((0 + 100 - 10) * 2 + 10 - 100);
    expect(scroll.y).toBeCloseTo((0 + 200 - 10) * 2 + 10 - 200);
  });

  it("zooms only inside its range", () => {
    const zoom = fitted();
    expect(zoom.canZoomOut()).toBe(false);
    zoom.zoomAt(100, { x: 0, y: 0 }, { x: 0, y: 0 }, pad);
    expect(zoom.magnify).toBeCloseTo(5);
    expect(zoom.canZoomIn()).toBe(false);
    expect(zoom.canZoomOut()).toBe(true);
  });

  it("keeps the magnification and the screen's center on a refit", () => {
    const zoom = fitted();
    zoom.zoomAt(WORLD_MAP.buttonStep, centerOf(viewport), { x: 0, y: 0 }, pad);
    const scroll = zoom.refit(60, viewport, { x: 100, y: 100 }, pad);
    expect(zoom.magnify).toBeCloseTo(2);
    expect(scroll.x).toBeCloseTo((100 + 100 - 10) * 2 + 10 - 100);
  });

  it("clamps the kept magnification when the fit grows", () => {
    const zoom = fitted();
    zoom.zoomAt(5, { x: 0, y: 0 }, { x: 0, y: 0 }, pad);
    zoom.refit(100, viewport, { x: 0, y: 0 }, pad);
    expect(zoom.magnify).toBeCloseTo(1.5);
  });

  it("resets to the whole view and refuses a non-finite point", () => {
    const zoom = fitted();
    zoom.zoomAt(WORLD_MAP.buttonStep, centerOf(viewport), { x: 0, y: 0 }, pad);
    zoom.reset();
    expect(zoom.magnify).toBe(1);
    expect(() => zoom.zoomAt(2, { x: Number.NaN, y: 0 }, { x: 0, y: 0 }, pad)).toThrow();
  });
});
