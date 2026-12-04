import type { GithubSnapshot } from '../../src/dashboard/snapshot';
import { ui, readSnapshot } from './store';
import type { Live, Operations, PanelRows, PanelState } from './types';

export function readOperations(): Operations | null { return readSnapshot().operations.value; }
export function readLive(): Live | null { return readSnapshot().live?.value ?? null; }
export function readCards() { return readSnapshot().github.value?.cards.value ?? []; }
export function readBoardNote(): string {
  const { status, at } = readSnapshot().github;
  return status === 'stale' && at ? `Last read ${at.slice(11, 16)} UTC` : '';
}
export function readGithubPart<K extends 'cards' | 'mergeQueue'>(name: K): { value: GithubSnapshot[K]['value']; problem: string } {
  const part = readSnapshot().github.value?.[name];
  if (!part) return { value: null, problem: 'Unavailable' };
  return { value: part.value, problem: part.error ?? '' };
}

const panelTitles: Record<keyof PanelRows, string> = {
  problems: 'Ledger check', coverage: 'Coverage', counters: 'Totals', usage_buckets: 'Usage chart', stage_time: 'Running time', waiting: 'Waiting time',
  waiting_stages: 'Waiting by stage', retries: 'Repeat attempts', stage_models: 'Tokens by stage and model', activity: 'Event log',
  delivery_coverage: 'Card coverage', lead: 'In flight', issue_to_dev: 'Issue to dev', dwell: 'Stage time', loops: 'Loops', rejections: 'Rejections', delivery_retries: 'Card retries',
  flow_stages: 'Stage flow', flow_moves: 'Card moves',
};
export function readPanel<K extends keyof PanelRows>(name: K, days: 1 | 7 | 30): PanelState<K> {
  const result = readSnapshot().analytics.value?.[name];
  if (!result) return { rows: null, problem: 'Unavailable' };
  if (result.error !== null) return { rows: null, problem: `${panelTitles[name]} failed: ${result.error}` };
  return { rows: result.ranges[days] as PanelRows[K][], problem: '' };
}
export function readSelected<K extends keyof PanelRows>(name: K): PanelState<K> { return readPanel(name, ui.days); }
export function readRow<K extends keyof PanelRows>(name: K): { row: PanelRows[K] | null; problem: string } {
  const { rows, problem } = readSelected(name);
  return { row: rows?.[0] ?? null, problem };
}
