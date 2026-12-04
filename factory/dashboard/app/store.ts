import type { FlowGeometry } from './flow-lines';
import type { Days, DialogId, Snapshot, Tab } from './types';

export const ui = {
  snapshot: null as Snapshot | null,
  days: 7 as Days,
  metric: 'cost' as 'cost' | 'tokens',
  grouping: 'stage' as 'stage' | 'model',
  tab: 'overview' as Tab,
  connected: false,
  streamFailed: false,
  failed: false,
  version: 0,
  flowGeometry: null as FlowGeometry | null,
  dialog: null as DialogId | null,
  pages: new Map<string, number>(),
  capacities: new Map<string, number>(),
};
let notify: (() => void) | null = null;

export function subscribe(listener: () => void): () => void {
  notify = listener;
  return () => { notify = null; };
}
export function update(change: () => void): void {
  change();
  if (!notify) throw new Error('The dashboard is not mounted');
  notify();
}
export function readSnapshot(): Snapshot {
  if (!ui.snapshot) throw new Error('No dashboard snapshot yet');
  return ui.snapshot;
}
export function setCapacity(key: string, value: number): void {
  if (ui.capacities.get(key) !== value) update(() => ui.capacities.set(key, value));
}
