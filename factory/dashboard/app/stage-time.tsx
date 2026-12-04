import { useRef } from 'preact/hooks';
import { explain } from './explain';
import { formatDuration } from './format';
import { names } from './labels';
import { paginate, readCapacity, useMeasuredCapacity } from './pager';
import { readRow, readSelected } from './read';
import type { DetailRows, PanelRows } from './types';
import { Fill } from './ui-parts';

type Part = [string, number, string];
type StageRow = { stage: string; run: number; wait: number; parts: Part[] };
type StageKey = 'agent_ms' | 'checks_ms' | 'build_ms' | 'factory_ms' | 'unsplit_ms';

const STAGE_PARTS: [StageKey, string, string][] = [['agent_ms', 'Agent', 'agent'], ['checks_ms', 'Checks', 'checks'], ['build_ms', 'Build', 'build'], ['factory_ms', 'Git and GitHub', 'factory'], ['unsplit_ms', 'Not split', 'unsplit']];
const STAGE_ROW_HEIGHT = 34;

function readStageRows(running: PanelRows['stage_time'][], waiting: PanelRows['waiting_stages'][]): StageRow[] {
  const stages = new Set([...running.map((row) => row.stage), ...waiting.map((row) => row.stage)]);
  return [...stages].map((stage) => {
    const row = running.find((item) => item.stage === stage);
    const parts: Part[] = row ? STAGE_PARTS.filter(([key]) => row[key] > 0).map(([key, label, className]) => [label, row[key], className]) : [];
    return { stage, run: row?.worker_ms ?? 0, wait: waiting.find((item) => item.stage === stage)?.waiting_ms ?? 0, parts };
  });
}
function StageBar({ row, maximum, waitingKnown }: { row: StageRow; maximum: number; waitingKnown: boolean }) {
  const segments: Part[] = [...row.parts, ['Waiting', row.wait, 'waiting']];
  const wait = waitingKnown ? formatDuration(row.wait) : '—';
  const details: DetailRows = [...row.parts.map(([name, value]): [string, string] => [name, formatDuration(value)]), ['Waiting', wait]];
  return <div className="stage-row">
    <span data-explain={explain(details)}>{names.stages[row.stage]}</span>
    <div className="stage-bar">{segments.map(([, value, name]) => <Fill key={name} className={name} percent={100 * value / maximum} />)}</div>
    <span className="stage-amount">{`${formatDuration(row.run)} / ${wait}`}</span>
  </div>;
}
function isWaitingKnown(): boolean { return readSelected('waiting_stages').rows !== null && readRow('waiting').row?.waiting_ms != null; }
export function StageTimePanel() {
  const running = readSelected('stage_time');
  const rows = running.rows ? readStageRows(running.rows, readSelected('waiting_stages').rows ?? []) : [];
  const maximum = Math.max(1, ...rows.map((row) => row.run + row.wait));
  const chart = useRef<HTMLDivElement>(null);
  useMeasuredCapacity('stage', chart, (node) => Math.max(1, Math.floor(node.clientHeight / STAGE_ROW_HEIGHT)));
  const { visible, controls } = paginate('stage', rows, readCapacity('stage'));
  const waitingKnown = isWaitingKnown();
  return <section className="panel chart-panel"><div className="heading"><h2>Time by stage</h2><div id="stage-pages" className="pager">{controls}</div></div>
    <div className="legend"><span className="agent-color">Agent</span><span className="checks-color">Checks</span><span className="build-color">Build</span><span className="factory-color">Git and GitHub</span><span className="unsplit-color">Not split</span><span className="waiting-color">Waiting</span></div>
    <div id="stage-chart" className="stage-chart" ref={chart}>{visible.length ? visible.map((row) => <StageBar key={row.stage} row={row} maximum={maximum} waitingKnown={waitingKnown} />) : <p className="empty">{running.rows ? 'No measured time' : running.problem}</p>}</div></section>;
}
