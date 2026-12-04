import { explain } from './explain';
import { formatAge, formatBytes, formatMemory, formatNumber } from './format';
import { names } from './labels';
import { IssueLink } from './links';
import { paginate, Rows, useZone } from './pager';
import { readBoardNote, readGithubPart, readLive, readOperations } from './read';
import { readSnapshot } from './store';
import type { Host, Job, Live } from './types';

function FunnelItem({ column, value, error }: { column: string; value: number | null; error: string }) {
  return <div><span>{names.columns[column]}</span><strong className={value === 0 ? 'zero' : undefined} data-explain={value === null ? explain([], error) : undefined}>{formatNumber(value)}</strong></div>;
}
export function Funnel() {
  const part = readSnapshot().github.value?.cards ?? null;
  const cards = part?.value ?? null;
  return <section className="panel"><div className="heading"><h2>Funnel</h2><span id="funnel-note" className="muted">{readBoardNote()}</span></div>
    <div id="funnel" className="funnel">{Object.keys(names.columns).map((column) => <FunnelItem key={column} column={column} value={cards ? cards.filter((card) => card.column === column).length : null} error={part?.error ?? 'Unavailable'} />)}</div></section>;
}
export function MergeQueue() {
  const { value: items, problem } = readGithubPart('mergeQueue');
  const rows = items ?? [];
  return <section className="panel merge-queue"><div className="heading"><h2>Merge queue{' '}<span id="merge-count" className="muted">{items ? String(items.length) : ''}</span></h2><span id="merge-note" className="muted">{readBoardNote()}</span></div>
    <ul id="merge-items" className="merge-items">{rows.length ? rows.map((item) => <li key={item.issue}><IssueLink text={`#${item.issue} ${item.title}`} issue={item.issue} /><span className={item.state === 'stuck' ? 'bad' : 'muted'}>{names.mergeStates[item.state]}</span></li>) : <li className="muted">{problem || 'Empty'}</li>}</ul></section>;
}
type Manager = NonNullable<Live['manager']>;
function readManagerAction(manager: Manager | null | undefined): string {
  if (!manager) return 'Activity unavailable';
  if (manager.status !== 'ok') return 'Activity stale';
  if (manager.phase === 'completed') return `Idle for ${formatAge(manager.since)}`;
  const phase = manager.intent ? `${names.actions[manager.intent]}: ${names.actions[manager.activity].toLowerCase()}` : names.actions[manager.activity];
  return `${phase}, ${formatAge(manager.since)} in phase`;
}
export function ManagerPanel() {
  return <section className="panel"><div className="heading"><h2>Manager</h2></div><p id="manager-action" className="clamp">{readManagerAction(readLive()?.manager)}</p></section>;
}
function Reading({ label, value }: { label: string; value: string }) { return <div><span>{label}</span><strong>{value}</strong></div>; }
function readRam(host: Host): string {
  const ram = host.ram.value;
  return ram ? `${(ram.used / 1073741824).toFixed(1)} / ${formatBytes(ram.total)}` : '—';
}
function readGpu(host: Host): string {
  const gpu = host.gpu.value;
  return gpu ? gpu.map((row) => `${row.utilization}%`).join(' / ') : '—';
}
function ServerTotals({ host }: { host: Host | null }) {
  if (!host) return <Reading label="Readings" value="Unavailable" />;
  const cpu = host.cpu.value === null ? '—' : `${host.cpu.value.toFixed(1)}%`;
  return <><Reading label="CPU" value={cpu} /><Reading label="RAM" value={readRam(host)} /><Reading label="GPU" value={readGpu(host)} /></>;
}
type Resource = NonNullable<NonNullable<Host['containers']>['value']>[number];
function readResourceTitle(resource: Resource, job: Job | undefined): string {
  if (!job) return resource.service;
  return job.issue === null ? names.stages[job.stage] : `#${job.issue}`;
}
function ResourceRow({ resource }: { resource: Resource }) {
  const job = readOperations()?.jobs.find((item) => item.key === resource.jobId);
  return <tr><td>{readResourceTitle(resource, job)}</td><td className="numeric">{`${resource.cpu.toFixed(1)}%`}</td><td className="numeric">{formatMemory(resource.memory)}</td></tr>;
}
function readStorageNote(host: Host | null): string {
  return host?.ssd.value ? `Disk free ${formatBytes(host.ssd.value.free)}. Container usage only.` : 'Disk reading unavailable';
}
export function ServerPanel() {
  const host = readSnapshot().host.value;
  const containers = host?.containers?.value;
  const zone = useZone('server');
  const { visible, controls } = paginate('server', containers ? [...containers].sort((a, b) => b.cpu - a.cpu) : [], zone.capacity);
  return <section className="panel server"><div className="heading"><h2>Server</h2></div><div id="server-totals" className="server-totals"><ServerTotals host={host} /></div>
    <div id="server-zone" className="table-zone" ref={zone.ref}><table><colgroup><col /><col /><col /></colgroup><thead><tr><th>Work</th><th>CPU</th><th>RAM</th></tr></thead>
      <tbody id="server-rows"><Rows rows={visible} render={(resource) => <ResourceRow resource={resource} />} empty={containers ? 'No measured containers' : 'Container readings unavailable'} columns={3} /></tbody></table></div>
    <div className="server-footer"><span id="server-note" className="muted clipped">{readStorageNote(host)}</span><div id="server-pages" className="pager">{controls}</div></div></section>;
}
