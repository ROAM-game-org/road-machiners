interface ChartDataset { label: string; hidden: boolean; data: (number | null)[]; backgroundColor: string }
interface ChartInstance {
  data: { labels: string[]; datasets: ChartDataset[] };
  canvas: HTMLCanvasElement;
  isDatasetVisible(index: number): boolean;
  update(): void;
  destroy(): void;
}
declare const Chart: {
  defaults: { color: string; font: { family: string; size: number } };
  new (canvas: HTMLElement, config: object): ChartInstance;
};
