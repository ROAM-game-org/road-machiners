import { describe, expect, it } from "vitest";
import { WORLD_MAP } from "../data/minimap";
import { Magnifier } from "./magnifier";

function fitted(fit: number, closest: number): Magnifier {
  const magnifier = new Magnifier();
  magnifier.refit(fit, closest);
  return magnifier;
}

describe("Magnifier", () => {
  it("spans from the fit to the closest density", () => {
    const magnifier = fitted(30, 150);
    expect(magnifier.max).toBeCloseTo(5);
    expect(magnifier.canZoomOut()).toBe(false);
    expect(magnifier.canZoomIn()).toBe(true);
  });

  it("steps by the button step and stops at both ends", () => {
    const magnifier = fitted(30, 150);
    expect(magnifier.step(1)).toBe(WORLD_MAP.buttonStep);
    magnifier.step(1);
    expect(magnifier.step(1)).toBeCloseTo(5 / 4);
    expect(magnifier.canZoomIn()).toBe(false);
    magnifier.zoomBy(0.001);
    expect(magnifier.value).toBe(1);
  });

  it("clamps the kept value when the fit grows", () => {
    const magnifier = fitted(30, 150);
    magnifier.zoomBy(5);
    magnifier.refit(100, 150);
    expect(magnifier.value).toBeCloseTo(1.5);
  });

  it("cannot zoom when the fit is at or past the closest view", () => {
    const magnifier = fitted(150, 150);
    expect(magnifier.canZoomIn()).toBe(false);
    expect(fitted(200, 150).max).toBe(1);
  });

  it("resets to the whole view", () => {
    const magnifier = fitted(30, 150);
    magnifier.step(1);
    magnifier.reset();
    expect(magnifier.value).toBe(1);
  });

  it("refuses non-finite numbers and use before a fit", () => {
    const magnifier = fitted(30, 150);
    expect(() => magnifier.zoomBy(Number.NaN)).toThrow();
    expect(() => magnifier.refit(Number.POSITIVE_INFINITY, 150)).toThrow();
    expect(() => new Magnifier().zoomBy(2)).toThrow();
  });
});
