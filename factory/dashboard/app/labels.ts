import type { Labels } from '../../src/dashboard/labels';
import type { Operations } from './types';

function showRawKeys(labels: Record<string, string>): Record<string, string> {
  return new Proxy(labels, { get: (target, key) => (typeof key === 'string' && Object.hasOwn(target, key) ? target[key] : String(key)) });
}

export const names = {
  stages: showRawKeys({}),
  actions: showRawKeys({}),
  reasons: showRawKeys({}),
  queues: showRawKeys({}),
  dwell: showRawKeys({}),
  loops: showRawKeys({}),
  mergeStates: showRawKeys({}),
  outcomes: showRawKeys({}),
  columns: {} as Record<string, string>,
  queueOrder: [] as (keyof Operations['queues'])[],
};

export function readLabels(labels: Labels): void {
  names.stages = showRawKeys(labels.stages);
  names.actions = showRawKeys(labels.activities);
  names.reasons = showRawKeys(labels.reasons);
  names.queues = showRawKeys(labels.queues);
  names.dwell = showRawKeys(labels.dwell);
  names.loops = showRawKeys(labels.loops);
  names.mergeStates = showRawKeys(labels.mergeStates);
  names.outcomes = showRawKeys(labels.outcomes);
  names.columns = labels.columns;
  names.queueOrder = Object.keys(labels.queues) as (keyof Operations['queues'])[];
}
