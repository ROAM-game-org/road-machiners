import { explain } from './explain';
import { formatAge, formatDuration } from './format';
import { names } from './labels';
import { IssueLink } from './links';
import { paginate, Rows, useZone } from './pager';
import { readCards, readLive, readOperations } from './read';
import { ui } from './store';
import type { Job, Live, Operations } from './types';

type Activity = Live['workers'][number];
type Wait = { stage: string; queue: string; issue: number | null; reasons: string[] };

function readWorkerTitle(job: Job): string {
  if (job.issue === null) return names.stages[job.stage];
  const card = readCards().find((item) => item.issue === job.issue);
  return card ? `#${job.issue} ${card.title}` : `#${job.issue}`;
}
function formatActivity(activity: Activity & { activity: string }): string {
  const action = names.actions[activity.activity];
  return 'milestone' in activity && activity.milestone ? `${activity.milestone}: ${action.toLowerCase()}` : action;
}
function readDoing(activity: Activity | undefined): string {
  if (!activity?.activity) return 'Activity unavailable';
  if (activity.status === 'stale') return 'Activity stale';
  if (activity.phase === 'failed') return 'Command failed';
  if (activity.phase === 'completed') return 'Next operation pending';
  return formatActivity(activity);
}
function WorkerRow({ job }: { job: Job }) {
  const text = readWorkerTitle(job);
  const activity = readLive()?.workers.find((item) => item.key === job.key);
  const progressAt = activity && 'progressAt' in activity ? activity.progressAt : null;
  const progress = progressAt ? formatAge(progressAt) : '—';
  return <tr>
    <td>{job.issue === null ? text : <IssueLink text={text} issue={job.issue} />}</td>
    <td>{names.stages[job.stage]}</td>
    <td>{readDoing(activity)}</td>
    <td className="numeric">{`${progress} / ${formatDuration(Date.now() - Date.parse(job.startedAt))}`}</td>
  </tr>;
}
function readQueueWaits(): Wait[] {
  const decisions = readLive()?.scheduler?.decisions ?? [];
  return decisions.filter((item) => item.reasons.length > 0 && !item.reasons.includes('issue-running'));
}
function readSchedulerStatus(status: string): string {
  const labels: Record<string, string> = { checking: 'Checking queues', ready: 'Queues checked', paused: 'Factory paused', 'disk-low': 'Starts blocked by low disk space', failed: 'Scheduler failed' };
  return labels[status];
}
function readSchedulerAvailability(scheduler: NonNullable<Live['scheduler']> | null | undefined): string | null {
  if (!scheduler) return 'Scheduler unavailable';
  if (scheduler.freshness !== 'ok') return 'Scheduler stale';
  if (scheduler.status !== 'ready') return readSchedulerStatus(scheduler.status);
  return null;
}
function readWaitingStatus(operations: Operations | null): string | null {
  if (!operations) return 'State unavailable';
  if (operations.status === 'paused') return 'Starts paused';
  return readSchedulerAvailability(readLive()?.scheduler);
}
function mergeWaits(items: Wait[]): Wait[] {
  const merged = new Map<string, Wait>();
  items.forEach((item, index) => {
    const key = item.issue === null ? `row:${index}` : `${item.issue}:${item.stage}`;
    const known = merged.get(key);
    merged.set(key, known ? { ...known, reasons: [...new Set([...known.reasons, ...item.reasons])] } : item);
  });
  return [...merged.values()];
}
function groupWaitsByReason(waits: Wait[]): [string, Wait[]][] {
  const groups = new Map<string, Wait[]>();
  for (const item of waits) for (const reason of item.reasons) groups.set(reason, [...(groups.get(reason) ?? []), item]);
  return [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
}
function formatWaitingCard(item: Wait): string { return item.issue === null ? names.stages[item.stage] : `#${item.issue} ${names.stages[item.stage]}`; }
function WhyCell({ waits }: { waits: Wait[] }) {
  const groups = groupWaitsByReason(waits);
  const text = groups.map(([reason, items]) => groups.length === 1 ? names.reasons[reason] : `${names.reasons[reason]} ${items.length}`).join(', ');
  return <td data-explain={explain(groups.map(([reason, items]) => [names.reasons[reason], items.map(formatWaitingCard).join(', ')]))}>{text}</td>;
}
function countClass(count: number): string { return count === 0 ? 'numeric zero' : 'numeric'; }
function BusyCell({ queue, waiting }: { queue: { busy: number; total: number } | undefined; waiting: number }) {
  if (queue === undefined) return <td className="numeric">—</td>;
  const crowded = queue.busy >= queue.total && waiting > 0;
  return <td className={crowded ? 'numeric high' : countClass(queue.busy)}>{`${queue.busy} / ${queue.total}`}</td>;
}
function QueueRow({ name, queue, waits }: { name: keyof Operations['queues']; queue: { busy: number; total: number } | undefined; waits: Wait[] | null }) {
  if (waits === null) return <tr><td>{names.queues[name]}</td><BusyCell queue={queue} waiting={0} /><td className="numeric">—</td><td /></tr>;
  return <tr><td>{names.queues[name]}</td><BusyCell queue={queue} waiting={waits.length} /><td className={countClass(waits.length)}>{String(waits.length)}</td><WhyCell waits={waits} /></tr>;
}
function readBusyCount(operations: Operations | null): string {
  if (!operations) return '';
  const queues = Object.values(operations.queues);
  const total = queues.reduce((sum, queue) => sum + queue.total, 0);
  const busy = queues.reduce((sum, queue) => sum + queue.busy, 0);
  return `${ui.snapshot?.operations.status === 'ok' ? '' : 'Last known: '}${busy} / ${total} busy`;
}
function Capacity({ operations }: { operations: Operations | null }) {
  const status = readWaitingStatus(operations);
  const waits = status === null ? mergeWaits(readQueueWaits()) : null;
  return <section className="capacity">
    <div className="heading"><h3>Queues{' '}<span id="free-count" className="muted">{readBusyCount(operations)}</span></h3><span id="capacity-status" className="muted">{status ?? ''}</span></div>
    <table className="queues"><colgroup><col /><col /><col /><col /></colgroup><thead><tr><th>Queue</th><th>Busy</th><th>Waiting</th><th>Why</th></tr></thead>
      <tbody id="queue-rows">{names.queueOrder.map((name) => <QueueRow key={name} name={name} queue={operations?.queues[name]} waits={waits === null ? null : waits.filter((item) => item.queue === name)} />)}</tbody></table>
  </section>;
}
export function WorkersPanel() {
  const operations = readOperations();
  const zone = useZone('worker');
  const { visible, controls } = paginate('worker', operations?.jobs ?? [], zone.capacity);
  return <section className="panel workers">
    <div className="heading"><h2>Workers</h2><div id="worker-pages" className="pager">{controls}</div></div>
    <div id="worker-zone" className="table-zone" ref={zone.ref}><table><colgroup><col /><col /><col /><col /></colgroup><thead><tr><th>Task</th><th>Stage</th><th>Doing</th><th>Progress / elapsed</th></tr></thead>
      <tbody id="worker-rows"><Rows rows={visible} render={(job) => <WorkerRow key={job.key} job={job} />} empty={operations ? 'No running jobs' : 'State unavailable'} columns={4} /></tbody></table></div>
    <Capacity operations={operations} />
  </section>;
}
