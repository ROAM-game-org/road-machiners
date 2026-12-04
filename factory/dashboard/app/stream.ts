import { readLabels } from './labels';
import { ui, update } from './store';
import type { Snapshot } from './types';

function acceptSnapshot(data: string): void {
  const snapshot = JSON.parse(data) as Snapshot;
  readLabels(snapshot.labels);
  update(() => { ui.snapshot = snapshot; ui.version++; ui.failed = false; ui.connected = true; });
}
export function startStream(): EventSource {
  const stream = new EventSource('/factory/api/events');
  stream.addEventListener('snapshot', (event) => {
    try { acceptSnapshot((event as MessageEvent<string>).data); }
    catch (error) { console.error('Invalid dashboard snapshot', error); update(() => { ui.failed = true; }); }
  });
  stream.addEventListener('error', () => update(() => { ui.connected = false; ui.streamFailed = true; }));
  return stream;
}
