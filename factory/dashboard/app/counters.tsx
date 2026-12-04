import type { ComponentChildren } from 'preact';
import { explain } from './explain';
import { countInputTokens, countTokens, formatCost, formatDuration, formatNumber } from './format';
import { readRow } from './read';
import type { DetailRows, PanelRows, Tokens } from './types';

export type CounterValue = { text: string; rows: DetailRows; note: string };
export const counterValue = (text: string, rows: DetailRows = [], note = ''): CounterValue => ({ text, rows, note });
export function Figure({ id, counter }: { id: string; counter: CounterValue | undefined }) {
  const value = counter ?? counterValue('—');
  return <strong id={id} data-explain={explain(value.rows, value.note)}>{value.text}</strong>;
}

export function Counter({ label, note, children }: { label: string; note?: string; children: ComponentChildren }) {
  return <section className="panel counter"><span data-explain={note ? explain([], note) : undefined}>{label}</span>{children}</section>;
}
function readTokens(row: PanelRows['counters']): Tokens | null {
  return row.input === null ? null : { input: row.input, output: Number(row.output), cacheRead: Number(row.cache_read), cacheWrite: Number(row.cache_write) };
}
function readWastedTokens(row: PanelRows['counters']): Tokens | null {
  return row.wasted_input === null ? null : { input: row.wasted_input, output: Number(row.wasted_output), cacheRead: Number(row.wasted_cache_read), cacheWrite: Number(row.wasted_cache_write) };
}
function readTokenCounters(tokens: Tokens | null): Record<string, CounterValue> {
  const input: DetailRows = tokens ? [['New input', formatNumber(tokens.input)], ['Cache read', formatNumber(tokens.cacheRead)], ['Cache write', formatNumber(tokens.cacheWrite)]] : [];
  return {
    'usage-tokens': counterValue(formatNumber(countTokens(tokens))),
    'usage-input': counterValue(formatNumber(countInputTokens(tokens)), input),
    'usage-output': counterValue(formatNumber(tokens?.output)),
  };
}
function readWaitCounter(): CounterValue {
  const { row } = readRow('waiting');
  if (!row || row.waiting_ms === null || !row.span_ms) return counterValue('—', [], 'Unavailable');
  return counterValue((row.waiting_ms / row.span_ms).toFixed(1), [['Card time', formatDuration(row.waiting_ms)], ['Clock time', formatDuration(row.span_ms)]]);
}
export function readUsageCounters(): { counters: Record<string, CounterValue>; problem: string } {
  const { row, problem } = readRow('counters');
  const counters: Record<string, CounterValue> = { 'usage-wait': readWaitCounter() };
  if (!row) {
    for (const id of ['usage-tokens', 'usage-input', 'usage-output', 'usage-time', 'usage-cost', 'usage-wasted-cost']) counters[id] = counterValue('—', [], problem || 'Unavailable');
    return { counters, problem };
  }
  const wasted = countTokens(readWastedTokens(row));
  Object.assign(counters, readTokenCounters(readTokens(row)), {
    'usage-time': counterValue(formatDuration(row.worker_ms)),
    'usage-cost': counterValue(formatCost(row.cost)),
    'usage-wasted-cost': counterValue(formatCost(row.wasted_cost), wasted == null ? [] : [['Tokens', formatNumber(wasted)]]),
  });
  return { counters, problem };
}
function readHistoryParts(): string[] {
  const { row, problem } = readRow('coverage');
  if (!row) return [problem];
  return [row.since ? `History from ${row.since.slice(0, 10)} UTC` : 'No recorded history', `${row.missing_usage} runs lack token counts`];
}
function readLeftOut(): string {
  const { row, problem } = readRow('problems');
  if (!row) return problem;
  const left = row.unreadable + row.untimed + row.uncosted;
  return left ? `${left} ledger records left out` : '';
}
export function readCoverage(countersProblem: string): string {
  const waiting = readRow('waiting');
  const parts = [countersProblem, ...readHistoryParts(), waiting.row ? `${waiting.row.gaps} wait gaps` : waiting.problem, readLeftOut()];
  return [...new Set(parts.filter(Boolean))].join(', ');
}
