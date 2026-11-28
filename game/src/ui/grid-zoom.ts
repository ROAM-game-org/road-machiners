import { CARD_ZOOM } from "../data/card-zoom";
import { Magnifier } from "./magnifier";
import type { Point, Size } from "./card-zoom";

function finitePoint(point: Point, what: string): Point {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error(`Grid zoom: ${what} is not finite`);
  return point;
}

export function anchored(ratio: number, point: Point, scroll: Point, pad: Point): Point {
  if (!Number.isFinite(ratio) || ratio <= 0) throw new Error(`Grid zoom: the ratio is ${ratio}, not a positive number`);
  finitePoint(point, "the anchor");
  finitePoint(scroll, "the scroll");
  finitePoint(pad, "the padding");
  return {
    x: (scroll.x + point.x - pad.x) * ratio + pad.x - point.x,
    y: (scroll.y + point.y - pad.y) * ratio + pad.y - point.y,
  };
}

export function centerOf(viewport: Size): Point {
  return { x: viewport.width / 2, y: viewport.height / 2 };
}

export class GridZoom {
  private readonly magnifier = new Magnifier();
  private fit = 0;

  get magnify(): number {
    return this.magnifier.value;
  }

  magnified(): boolean {
    return this.magnifier.value > 1;
  }

  refit(fitPxPerMeter: number, viewport: Size, scroll: Point, pad: Point): Point {
    const before = this.fit * this.magnifier.value;
    this.fit = fitPxPerMeter;
    this.magnifier.refit(fitPxPerMeter, CARD_ZOOM.closestPxPerMeter);
    if (before === 0) return scroll;
    return anchored((this.fit * this.magnifier.value) / before, centerOf(viewport), scroll, pad);
  }

  zoomAt(factor: number, point: Point, scroll: Point, pad: Point): Point {
    finitePoint(point, "the zoom point");
    return anchored(this.magnifier.zoomBy(factor), point, scroll, pad);
  }

  step(direction: 1 | -1, viewport: Size, scroll: Point, pad: Point): Point {
    return anchored(this.magnifier.step(direction), centerOf(viewport), scroll, pad);
  }

  reset(): void {
    this.magnifier.reset();
  }

  canZoomIn(): boolean {
    return this.fit > 0 && this.magnifier.canZoomIn();
  }

  canZoomOut(): boolean {
    return this.fit > 0 && this.magnifier.canZoomOut();
  }
}
