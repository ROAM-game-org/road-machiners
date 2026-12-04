import { createNode, getElement, readSize, readToken } from './dom';
import { formatCost, formatNumber } from './format';
import { names } from './labels';
import { readSnapshot, ui } from './store';
import { createDetailNodes, hideDetail, placeDetail } from './tooltip';
import type { DetailRows, PanelRows } from './types';

type Bucket = PanelRows['usage_buckets'][];
type Slot = { label: string; bucket: Bucket };
type ChartPoint = { raw: number | null; dataset: { label: string } };
type ChartTooltip = { opacity: number; title: string[]; caretX: number; caretY: number; dataPoints?: ChartPoint[] };
export type UsageView = { slots: Slot[]; keys: string[] };

const segmentTokens = Array.from({ length: 10 }, (_, index) => `--series-${index + 1}`);
let segmentColors: string[] = [];
let usageChart: ChartInstance | null = null;

function formatUsageValue(value: number | null): string { return ui.metric === 'tokens' ? formatNumber(value) : formatCost(value); }
function readUsageSlots(rows: Bucket): Slot[] {
  const hourly = ui.days === 1;
  const end = new Date(readSnapshot().generatedAt);
  if (hourly) end.setUTCMinutes(0, 0, 0); else end.setUTCHours(0, 0, 0, 0);
  const count = hourly ? 25 : ui.days + 1;
  return Array.from({ length: count }, (_, index) => {
    const start = new Date(end.getTime() - (count - 1 - index) * (hourly ? 3600000 : 86400000)).toISOString().slice(0, hourly ? 13 : 10);
    return { label: hourly ? `${start.slice(11)}:00` : start.slice(5), bucket: rows.filter((row) => row.start === start) };
  });
}
function readSegments(bucket: Bucket): Record<string, PanelRows['usage_buckets']> {
  return Object.fromEntries(bucket.filter((row) => row.grouping === ui.grouping).map((row) => [row.key, row]));
}
function readSegmentValue(bucket: Bucket, key: string): number | null {
  const metric = ui.metric;
  if (!bucket.length || (metric === 'tokens' && bucket.every((row) => row.tokens === null))) return null;
  return readSegments(bucket)[key]?.[metric] ?? 0;
}
function readSegmentKeys(slots: Slot[]): string[] {
  const metric = ui.metric;
  const totals = new Map<string, number>();
  for (const slot of slots) for (const [key, segment] of Object.entries(readSegments(slot.bucket))) totals.set(key, (totals.get(key) ?? 0) + (segment[metric] ?? 0));
  return [...totals.keys()].filter((key) => (totals.get(key) ?? 0) > 0).sort((a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0));
}
function readSegmentLabel(key: string): string {
  if (ui.grouping === 'stage') return names.stages[key];
  return key === 'unattributed' ? 'No model data' : key.replace(/^claude-/, '');
}
export function readUsageView(rows: Bucket | null): UsageView {
  const slots = rows ? readUsageSlots(rows) : [];
  return { slots, keys: readSegmentKeys(slots) };
}
function renderChartDetail(chart: ChartInstance, tooltip: ChartTooltip): void {
  const points = tooltip.dataPoints ?? [];
  if (tooltip.opacity === 0 || !points.length) return hideDetail();
  const rows: DetailRows = points.map((item) => [item.dataset.label, formatUsageValue(item.raw)]);
  rows.push(['Total', formatUsageValue(points.reduce((sum, item) => sum + (item.raw ?? 0), 0))]);
  const canvas = chart.canvas.getBoundingClientRect();
  placeDetail([createNode('p', tooltip.title.join(' '), 'muted'), ...createDetailNodes({ rows, note: '' })], { left: canvas.left + tooltip.caretX, bottom: canvas.top + tooltip.caretY });
}
function createUsageTooltip() {
  return {
    enabled: false,
    filter: (item: ChartPoint) => item.raw !== null && item.raw > 0,
    itemSort: (a: ChartPoint, b: ChartPoint) => (b.raw ?? 0) - (a.raw ?? 0),
    external: ({ chart, tooltip }: { chart: ChartInstance; tooltip: ChartTooltip }) => renderChartDetail(chart, tooltip),
  };
}
function createUsageChart(canvas: HTMLElement): ChartInstance {
  segmentColors = segmentTokens.map(readToken);
  Chart.defaults.color = readToken('--ink-muted');
  Chart.defaults.font.family = readToken('--font-mono');
  Chart.defaults.font.size = readSize('--text-caption');
  return new Chart(canvas, { type: 'bar', data: { labels: [], datasets: [] }, options: {
    animation: false, maintainAspectRatio: false,
    scales: { x: { stacked: true, grid: { display: false }, ticks: { maxRotation: 0 } }, y: { stacked: true, grid: { color: readToken('--line-faint') }, ticks: { callback: (value: number) => formatUsageValue(value) } } },
    plugins: { legend: { position: 'right', labels: { boxWidth: readSize('--space-5'), font: { family: readToken('--font-ui'), size: readSize('--text-dense') } } }, tooltip: createUsageTooltip() },
    interaction: { mode: 'index', intersect: false },
  } });
}
function readUsageChart(): ChartInstance {
  const canvas = getElement('usage-chart');
  if (usageChart && usageChart.canvas !== canvas) {
    usageChart.destroy();
    usageChart = null;
  }
  usageChart ??= createUsageChart(canvas);
  return usageChart;
}
export function drawUsageChart(view: UsageView): void {
  const chart = readUsageChart();
  const hidden = new Set(chart.data.datasets.filter((_, index) => !chart.isDatasetVisible(index)).map((dataset) => dataset.label));
  chart.data.labels = view.slots.map((slot) => slot.label);
  chart.data.datasets = view.keys.map((key, index) => {
    const label = readSegmentLabel(key);
    return { label, hidden: hidden.has(label), data: view.slots.map((slot) => readSegmentValue(slot.bucket, key)), backgroundColor: segmentColors[index % segmentColors.length] };
  });
  chart.update();
}
