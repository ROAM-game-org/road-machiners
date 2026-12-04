import { TABPANEL } from './tabpanel';
import { Counter, counterValue, Figure } from './counters';
import type { CounterValue } from './counters';
import { explain } from './explain';
import { formatCount, formatDuration, formatRate } from './format';
import { names } from './labels';
import { paginate, Rows, useZone } from './pager';
import { PeriodButtons } from './period';
import { readRow, readSelected } from './read';
import { readSnapshot } from './store';
import type { DetailRows, PanelRows, PanelState } from './types';
import { Fill } from './ui-parts';

type Coverage = { row: PanelRows['delivery_coverage'] | null; problem: string };

export function readDeliveryCoverage(coverage: Coverage): string {
  const analytics = readSnapshot().analytics;
  if (analytics.status === 'unavailable') return 'Card records unavailable';
  if (!coverage.row) return coverage.problem;
  if (coverage.row.since === null) return 'No card moves recorded yet';
  const prefix = analytics.status === 'ok' ? '' : 'Last known: ';
  return `${prefix}${coverage.row.issues} cards, records since ${coverage.row.since.slice(0, 10)} UTC`;
}
function readDeliveryNotes(coverage: PanelRows['delivery_coverage'] | null, lead: { row: PanelRows['lead'] | null; problem: string }): { rows: DetailRows; note: string } {
  if (!coverage || coverage.since === null) return { rows: [], note: '' };
  const rows: DetailRows = [['Joined before records', formatCount(coverage.legacy)], ['Hotfix, release or private', formatCount(coverage.excluded)]];
  if (lead.row) rows.push(['Merges without a start', formatCount(lead.row.missing_start)]);
  return { rows, note: lead.row ? '' : lead.problem };
}
function readIssueRows(row: PanelRows['issue_to_dev']): DetailRows {
  const rows: DetailRows = row.issues ? [['Issues', formatCount(row.issues)], ['Fastest', formatDuration(row.fastest_ms)], ['Slowest', formatDuration(row.slowest_ms)]] : [];
  return row.missing_open ? [...rows, ['No open date', formatCount(row.missing_open)]] : rows;
}
function readIssueCounters(): Record<string, CounterValue> {
  const { row, problem } = readRow('issue_to_dev');
  if (!row) return { 'issue-mean': counterValue('—', [], problem), 'issue-median': counterValue('—', [], problem) };
  const note = row.issues ? '' : 'No issue merged into dev in the period';
  return { 'issue-mean': counterValue(formatDuration(row.mean_ms), readIssueRows(row), note), 'issue-median': counterValue(formatDuration(row.median_ms), readIssueRows(row), note) };
}
function readRejectionCounters(): Record<string, CounterValue> {
  const counters: Record<string, CounterValue> = {};
  for (const row of readSelected('rejections').rows ?? []) {
    counters[`${row.gate}-rate`] = counterValue(formatRate(row.rejected, row.decided), [[row.gate === 'committee' ? 'Denied' : 'Refused', formatCount(row.rejected)], ['Decided', formatCount(row.decided)]]);
  }
  return counters;
}
function readRecordedCounters(coverage: PanelRows['delivery_coverage'] | null): Record<string, CounterValue> {
  const counters: Record<string, CounterValue> = {};
  const lead = readRow('lead').row;
  if (lead) counters['lead-open'] = counterValue(String(lead.open), lead.open ? [['Mean age', formatDuration(lead.open_mean_ms)]] : []);
  if (coverage) counters['loop-rate'] = counterValue(formatRate(coverage.looped, coverage.issues), [['Sent back', formatCount(coverage.looped)], ['Cards', formatCount(coverage.issues)]]);
  return { ...counters, ...readRejectionCounters() };
}
function readDeliveryCounters(coverage: PanelRows['delivery_coverage'] | null): Record<string, CounterValue> {
  const counters: Record<string, CounterValue> = {};
  for (const id of ['lead-open', 'loop-rate', 'triage-rate', 'design-rate', 'committee-rate']) counters[id] = counterValue('—', [], 'Unavailable');
  return coverage?.since === null ? counters : { ...counters, ...readRecordedCounters(coverage) };
}
function countClass(count: number): string { return count === 0 ? 'numeric zero' : 'numeric'; }
function CountCell({ count }: { count: number }) { return <td className={countClass(count)}>{String(count)}</td>; }
function DwellRow({ row, maximum }: { row: PanelRows['dwell']; maximum: number }) {
  return <tr><td>{names.dwell[row.stage]}</td><td className="dwell-bar" aria-hidden="true"><Fill percent={row.mean_ms === null ? 0 : 100 * row.mean_ms / maximum} /></td>
    <td className="numeric">{formatDuration(row.mean_ms)}</td><td className="numeric">{formatDuration(row.median_ms)}</td><CountCell count={row.count} />
    <td className={countClass(row.open)}>{row.open ? `${row.open}, ${formatDuration(row.open_mean_ms)}` : '0'}</td></tr>;
}
function readDeliveryEmpty(noCards: boolean, panel: { rows: unknown[] | null; problem: string }, empty: string): string {
  if (noCards) return 'No card moves recorded yet';
  return panel.rows ? empty : panel.problem;
}
function readDeliveryRows<K extends keyof PanelRows>(noCards: boolean, panel: PanelState<K>): PanelRows[K][] { return noCards ? [] : panel.rows ?? []; }
function DwellPanel({ noCards }: { noCards: boolean }) {
  const dwell = readSelected('dwell');
  const rows = readDeliveryRows(noCards, dwell);
  const maximum = Math.max(1, ...rows.map((row) => row.mean_ms ?? 0));
  const zone = useZone('dwell');
  const { visible, controls } = paginate('dwell', rows, zone.capacity);
  return <section className="panel table-panel dwell-panel"><div className="heading"><h2>Time in stage</h2><div id="dwell-pages" className="pager">{controls}</div></div>
    <div id="dwell-zone" className="table-zone" ref={zone.ref}><table className="dwell"><thead><tr><th scope="col">Stage</th><th aria-hidden="true" /><th scope="col">Mean</th><th scope="col">Median</th><th scope="col">Done</th><th scope="col"><span data-explain={explain([], 'Open stages are not in the means')}>Open, age</span></th></tr></thead>
      <tbody id="dwell-rows"><Rows rows={visible} render={(row) => <DwellRow row={row} maximum={maximum} />} empty={readDeliveryEmpty(noCards, dwell, '')} columns={6} /></tbody></table></div></section>;
}
function LoopsPanel({ noCards }: { noCards: boolean }) {
  const loops = readSelected('loops');
  const zone = useZone('loop');
  const { visible, controls } = paginate('loop', readDeliveryRows(noCards, loops).filter((row) => row.events > 0), zone.capacity);
  return <section className="panel table-panel"><div className="heading"><h2>Loops back</h2><div id="loop-pages" className="pager">{controls}</div></div>
    <div id="loop-zone" className="table-zone" ref={zone.ref}><table><thead><tr><th scope="col">Transition</th><th scope="col">Moves</th><th scope="col">Cards</th></tr></thead>
      <tbody id="loop-rows"><Rows rows={visible} render={(row) => <tr><td>{names.loops[row.step]}</td><CountCell count={row.events} /><CountCell count={row.issues} /></tr>} empty={readDeliveryEmpty(noCards, loops, 'No card sent back in the period')} columns={3} /></tbody></table></div></section>;
}
function StageRetryPanel({ noCards }: { noCards: boolean }) {
  const retries = readSelected('delivery_retries');
  const zone = useZone('stage-retry');
  const { visible, controls } = paginate('stage-retry', readDeliveryRows(noCards, retries).filter((row) => row.runs > 0), zone.capacity);
  return <section className="panel table-panel"><div className="heading"><h2>Failed job retries</h2><div id="stage-retry-pages" className="pager">{controls}</div></div>
    <div id="stage-retry-zone" className="table-zone" ref={zone.ref}><table><thead><tr><th scope="col">Stage</th><th scope="col">Failed runs</th><th scope="col">Cards</th></tr></thead>
      <tbody id="stage-retry-rows"><Rows rows={visible} render={(row) => <tr><td>{names.stages[row.stage]}</td><CountCell count={row.runs} /><CountCell count={row.issues} /></tr>} empty={readDeliveryEmpty(noCards, retries, 'No failed card job in the period')} columns={3} /></tbody></table></div></section>;
}
const COUNTER_NOTES = {
  'issue-mean': 'Mean calendar time from the issue being opened to its merge into dev, for issues merged in the period',
  'issue-median': 'Median calendar time from the issue being opened to its merge into dev, for issues merged in the period',
  'lead-open': 'Accepted cards not yet merged or closed',
  'loop-rate': 'Cards sent back at least once, of cards with a move in the period',
  'triage-rate': 'Cards triage refused, of cards it decided in the period. Each card counts once, by its latest decision',
  'design-rate': 'Cards design refused, of cards it decided in the period. Each card counts once, by its latest decision',
  'committee-rate': 'Cards the committee denied, of cards it approved or denied in the period. Patch, redesign and removal are not rejections',
};
const COUNTER_LABELS: [keyof typeof COUNTER_NOTES, string][] = [['issue-mean', 'Issue to dev, mean'], ['issue-median', 'Issue to dev, median'], ['lead-open', 'In flight'], ['loop-rate', 'Sent back'], ['triage-rate', 'Triage refused'], ['design-rate', 'Design refused'], ['committee-rate', 'Committee denied']];
export function DeliveryView({ hidden }: { hidden: boolean }) {
  const coverage = readRow('delivery_coverage');
  const notes = readDeliveryNotes(coverage.row, readRow('lead'));
  const counters = { ...readDeliveryCounters(coverage.row), ...readIssueCounters() };
  const noCards = coverage.row?.since === null;
  return <main id="delivery" className="analytics view" {...TABPANEL} aria-labelledby="delivery-tab" hidden={hidden}>
    <div className="analytics-toolbar"><PeriodButtons label="Delivery period" /><span id="delivery-coverage" className="muted clipped" data-explain={explain(notes.rows, notes.note)}>{readDeliveryCoverage(coverage)}</span></div>
    <div className="counters">{COUNTER_LABELS.map(([id, label]) => <Counter key={id} label={label} note={COUNTER_NOTES[id]}><Figure id={id} counter={counters[id]} /></Counter>)}</div>
    <div className="analytics-grid delivery-grid"><DwellPanel noCards={noCards} /><LoopsPanel noCards={noCards} /><StageRetryPanel noCards={noCards} /></div>
  </main>;
}
