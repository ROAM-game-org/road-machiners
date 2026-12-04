import { useEffect, useState } from 'preact/hooks';
import { ui } from './store';
import type { Snapshot } from './types';

function useSecondTick(): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((tick) => tick + 1), 1000);
    return () => clearInterval(timer);
  }, []);
}
function readConnection(): string {
  if (ui.failed) return 'Invalid data';
  if (ui.snapshot) return ui.connected ? 'Live' : 'Reconnecting';
  return ui.streamFailed ? 'Reconnecting' : 'Connecting';
}
export function Connection() {
  useSecondTick();
  const bad = ui.snapshot !== null && !ui.failed && !ui.connected;
  return <span id="connection" role="status" className={bad ? 'bad' : undefined}>{readConnection()}</span>;
}
function readPauseNotice(snapshot: Snapshot): string {
  const operations = snapshot.operations.value;
  if (operations?.status !== 'paused') return '';
  const prefix = snapshot.operations.status === 'ok' ? 'Paused' : 'Last known state: paused';
  const reason = operations.pauseReason === 'agent-usage-limit' ? 'Claude weekly usage limit reported. Awaiting quota reset or committee decision.' : 'Operator pause. No public reason recorded.';
  return `${prefix}: ${reason}`;
}
function readSourceStatus(snapshot: Snapshot): { text: string; paused: boolean } {
  const sources: [string, { status: string } | undefined][] = [['State', snapshot.operations], ['GitHub', snapshot.github], ['Usage', snapshot.analytics], ['Host', snapshot.host], ['Activity', snapshot.live]];
  const failures = sources.filter(([, source]) => source?.status !== 'ok').map(([name, source]) => `${name} ${source?.status ?? 'unavailable'}`);
  const pause = readPauseNotice(snapshot);
  return { text: [pause, ...failures].filter(Boolean).join(' / '), paused: Boolean(pause) };
}
export function SourceStatus() {
  useSecondTick();
  const status = ui.snapshot ? readSourceStatus(ui.snapshot) : { text: 'Waiting for data', paused: false };
  return <div id="source-status" className={status.paused ? 'source-status paused' : 'source-status'} role="status">{status.text}</div>;
}
