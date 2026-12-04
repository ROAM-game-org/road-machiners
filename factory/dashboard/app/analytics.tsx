import { TABPANEL } from './tabpanel';
import { ChartPanel } from './chart-panel';
import { Counter, Figure, readCoverage, readUsageCounters } from './counters';
import { explain } from './explain';
import { countInputTokens, countTokens, formatCost, formatDuration, formatNumber } from './format';
import { names } from './labels';
import { paginate, Rows, useZone } from './pager';
import { PeriodButtons } from './period';
import { readSelected } from './read';
import { StageTimePanel } from './stage-time';
import type { DetailRows, PanelRows, Tokens } from './types';

type Usage = Tokens & { stage: string; model: string; cost: number };

function countClass(count: number | null): string { return count === 0 ? 'numeric zero' : 'numeric'; }
function RetryRow({ item }: { item: PanelRows['retries'] }) {
  return <tr><td>{names.outcomes[item.outcome]}</td><td className={countClass(item.runs)}>{String(item.runs)}</td><td className="numeric">{formatDuration(item.worker_ms)}</td><td className="numeric">{formatCost(item.cost)}</td></tr>;
}
function RetryPanel() {
  const retries = readSelected('retries');
  const zone = useZone('retry');
  const { visible, controls } = paginate('retry', retries.rows ?? [], zone.capacity);
  return <section className="panel table-panel"><div className="heading"><h2>Repeat attempts</h2><div id="retry-pages" className="pager">{controls}</div></div>
    <div id="retry-zone" className="table-zone" ref={zone.ref}><table><thead><tr><th>Previous outcome</th><th>Runs</th><th>Time</th><th>Estimated cost</th></tr></thead>
      <tbody id="retry-rows"><Rows rows={visible} render={(item) => <RetryRow item={item} />} empty={retries.rows ? 'No linked repeat attempts' : retries.problem} columns={4} /></tbody></table></div></section>;
}
function readModelUsage(row: PanelRows['stage_models']): Usage {
  return { stage: row.stage, model: row.model, input: row.input, output: row.output, cacheRead: row.cache_read, cacheWrite: row.cache_write, cost: row.cost };
}
function sumModels(rows: Usage[]): Usage[] {
  const totals = new Map<string, Usage>();
  for (const row of rows) {
    const total = totals.get(row.model) ?? { stage: '', model: row.model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
    totals.set(row.model, { ...total, input: total.input + row.input, output: total.output + row.output, cacheRead: total.cacheRead + row.cacheRead, cacheWrite: total.cacheWrite + row.cacheWrite, cost: total.cost + row.cost });
  }
  return [...totals.values()];
}
function readStageModelNames(rows: Usage[]): string[] {
  const totals = new Map<string, number>();
  for (const row of rows) totals.set(row.stage, (totals.get(row.stage) ?? 0) + (countTokens(row) ?? 0));
  return [...totals.keys()].sort((a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0));
}
function readStageModelRows(usage: Usage, measure: 'input' | 'output'): DetailRows {
  if (measure !== 'input') return [];
  return [['New input', formatNumber(usage.input)], ['Cache read', formatNumber(usage.cacheRead)], ['Cache write', formatNumber(usage.cacheWrite)], ['Estimated cost', formatCost(usage.cost)]];
}
function StageModelCell({ usage, measure }: { usage: Usage | undefined; measure: 'input' | 'output' }) {
  const value = usage ? (measure === 'input' ? countInputTokens(usage) : usage.output) : null;
  return <td className={countClass(value)} data-explain={usage ? explain(readStageModelRows(usage, measure)) : undefined}>{formatNumber(value)}</td>;
}
type ModelRowProps = { stage: string | null; models: string[]; totals: Usage[]; stageModels: Usage[] };
function StageModelRow({ stage, models, totals, stageModels }: ModelRowProps) {
  return <tr><td>{stage === null ? 'Total' : names.stages[stage]}</td>{models.flatMap((model) => {
    const usage = stage === null ? totals.find((item) => item.model === model) : stageModels.find((item) => item.stage === stage && item.model === model);
    return [<StageModelCell key={`${model}-input`} usage={usage} measure="input" />, <StageModelCell key={`${model}-output`} usage={usage} measure="output" />];
  })}</tr>;
}
function StageModelPanel() {
  const { rows, problem } = readSelected('stage_models');
  const stageModels = (rows ?? []).map(readModelUsage);
  const totals = sumModels(stageModels);
  const models = [...totals].sort((a, b) => (countTokens(b) ?? 0) - (countTokens(a) ?? 0)).map((item) => item.model);
  const columns = paginate('model-column', models, 2);
  const zone = useZone('stage-model');
  const stageRows = paginate<string | null>('stage-model', models.length ? [null, ...readStageModelNames(stageModels)] : [], zone.capacity);
  return <section className="panel table-panel"><div className="heading"><h2>Tokens by stage × model</h2><div id="model-column-pages" className="pager">{columns.controls}</div></div>
    <div id="stage-model-zone" className="table-zone" ref={zone.ref}><table className="stage-model"><thead>
      <tr id="stage-model-header"><th rowSpan={2} scope="col">Stage</th>{columns.visible.map((model) => <th key={model} colSpan={2} scope="colgroup">{model}</th>)}</tr>
      <tr id="stage-model-measures">{columns.visible.flatMap((model) => [<th key={`${model}-input`} scope="col">Input with cache</th>, <th key={`${model}-output`} scope="col">Output</th>])}</tr></thead>
      <tbody id="stage-model-rows"><Rows rows={stageRows.visible} render={(stage) => <StageModelRow stage={stage} models={columns.visible} totals={totals} stageModels={stageModels} />} empty={rows ? 'No measured model tokens' : problem} columns={columns.visible.length * 2 + 1} /></tbody></table></div>
    <div id="stage-model-pages" className="pager">{stageRows.controls}</div></section>;
}

export function AnalyticsView({ hidden }: { hidden: boolean }) {
  const { counters, problem } = readUsageCounters();
  return <main id="analytics" className="analytics view" {...TABPANEL} aria-labelledby="analytics-tab" hidden={hidden}>
    <div className="analytics-toolbar"><PeriodButtons label="Period" id="period" /><span id="coverage" className="muted clipped">{readCoverage(problem)}</span></div>
    <div className="counters">
      <section className="panel token-counter" aria-label="Tokens">
        <div className="counter"><span>Total tokens</span><Figure id="usage-tokens" counter={counters['usage-tokens']} /></div>
        <div className="counter"><span>Input with cache</span><Figure id="usage-input" counter={counters['usage-input']} /></div>
        <div className="counter"><span>Output</span><Figure id="usage-output" counter={counters['usage-output']} /></div>
      </section>
      <Counter label="Worker time"><Figure id="usage-time" counter={counters['usage-time']} /></Counter>
      <Counter label="Estimated cost"><Figure id="usage-cost" counter={counters['usage-cost']} /></Counter>
      <Counter label="Wasted" note="Spend of jobs that failed, died or timed out"><Figure id="usage-wasted-cost" counter={counters['usage-wasted-cost']} /></Counter>
      <Counter label="Cards waiting, average"><Figure id="usage-wait" counter={counters['usage-wait']} /></Counter>
    </div>
    <div className="analytics-grid"><ChartPanel /><StageTimePanel /><RetryPanel /><StageModelPanel /></div>
  </main>;
}
