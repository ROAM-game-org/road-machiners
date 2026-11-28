import { WORLD_MAP } from "../data/minimap";

function positive(value: number, what: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`Magnifier: ${what} is ${value}, not a positive number`);
  return value;
}

export class Magnifier {
  private ratio = 1;
  private maximum = 1;
  private fitted = false;

  refit(fitPxPerMeter: number, closestPxPerMeter: number): void {
    this.maximum = Math.max(1, positive(closestPxPerMeter, "closest density") / positive(fitPxPerMeter, "fit density"));
    this.fitted = true;
    this.ratio = Math.min(this.ratio, this.maximum);
  }

  private ready(): void {
    if (!this.fitted) throw new Error("Magnifier was used before its first refit");
  }

  get value(): number {
    return this.ratio;
  }

  get max(): number {
    this.ready();
    return this.maximum;
  }

  zoomBy(factor: number): number {
    this.ready();
    positive(factor, "factor");
    const next = Math.min(this.maximum, Math.max(1, this.ratio * factor));
    const applied = next / this.ratio;
    this.ratio = next;
    return applied;
  }

  step(direction: 1 | -1): number {
    return this.zoomBy(WORLD_MAP.buttonStep ** direction);
  }

  reset(): void {
    this.ratio = 1;
  }

  canZoomIn(): boolean {
    this.ready();
    return this.ratio < this.maximum - 1e-9;
  }

  canZoomOut(): boolean {
    this.ready();
    return this.ratio > 1 + 1e-9;
  }
}
