import { TABPANEL } from './tabpanel';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { readDeliveryCoverage } from './delivery';
import { explain } from './explain';
import { formatCount, formatDuration } from './format';
import { names } from './labels';
import { FlowLines, measureFlow } from './flow-lines';
import type { FlowGeometry } from './flow-lines';
import { PeriodButtons } from './period';
import { readRow, readSelected } from './read';
import { ui, update } from './store';
import type { DetailRows, PanelRows, PanelState } from './types';
import { Fill } from './ui-parts';

type FlowRow = PanelRows['flow_stages'];
type Block = [string, number, string];
type PartKey = 'agent_ms' | 'checks_ms' | 'build_ms' | 'factory_ms';

const FLOW_PARTS: [PartKey, string, string][] = [['agent_ms', 'Agent', 'agent'], ['checks_ms', 'Checks', 'checks'], ['build_ms', 'Build', 'build'], ['factory_ms', 'Git and GitHub', 'factory']];

function formatFlowTime(ms: number): string { return ms >= 36000000 ? `${Math.round(ms / 3600000)}h` : formatDuration(ms); }
function readFlowBlocks(row: FlowRow): Block[] {
  const wait: Block = row.waits_on === 'committee' ? ['Committee', row.wait_ms, 'committee'] : ['Waiting', row.wait_ms, 'wait'];
  return [wait, ...FLOW_PARTS.filter(([key]) => row[key] > 0).map(([key, label, className]): Block => [label, row[key], className])];
}
function FlowBar({ block, maximum }: { block: Block; maximum: number }) {
  const [label, ms, className] = block;
  return <div className={`flow-bar ${className}`}>
    <div className="flow-bar-head"><span>{label}</span><span className={ms ? 'flow-amount' : 'flow-amount zero'}>{formatFlowTime(ms)}</span></div>
    <span className="flow-track"><Fill className={className} percent={100 * ms / maximum} /></span>
  </div>;
}
function FlowVisits({ row }: { row: FlowRow }) {
  const unknown = row.unknown_visits ? `, ${formatCount(row.unknown_visits)} unmeasured` : '';
  const rows: DetailRows = row.visits ? readFlowBlocks(row).map(([label, ms]): [string, string] => [`${label}, per visit`, formatDuration(ms / row.visits)]) : [];
  const note = unknown ? 'Unmeasured visits overlap a job recorded before jobs listed their parts, so their time is left out' : '';
  return <span className={row.visits ? 'flow-visits clipped' : 'flow-visits clipped zero'} data-explain={explain(rows, note)}>{`${formatCount(row.visits)} visits${unknown}`}</span>;
}
function FlowStage({ row, maximum, worst }: { row: FlowRow; maximum: number; worst: string | null }) {
  return <div className={row.stage === worst ? 'flow-stage worst' : 'flow-stage'}><h3>{names.dwell[row.stage]}</h3>
    {readFlowBlocks(row).map((block) => <FlowBar key={block[2]} block={block} maximum={maximum} />)}<FlowVisits row={row} /></div>;
}
function readWorstStage(rows: FlowRow[]): string | null {
  const waiting = rows.filter((row) => row.waits_on === 'workers' && row.wait_ms > 0).sort((a, b) => b.wait_ms - a.wait_ms);
  return waiting[0]?.stage ?? null;
}
function readFlowProblem(stagePanel: PanelState<'flow_stages'>, movePanel: PanelState<'flow_moves'>, noCards: boolean): string {
  if (noCards) return 'No card moves recorded yet';
  return stagePanel.rows && movePanel.rows ? '' : stagePanel.problem || movePanel.problem;
}
function useFlowGeometry(map: { current: HTMLDivElement | null }, active: boolean): FlowGeometry | null {
  useLayoutEffect(() => {
    if (!active || !map.current?.getClientRects().length) return;
    const next = measureFlow(map.current);
    if (JSON.stringify(next) !== JSON.stringify(ui.flowGeometry)) update(() => { ui.flowGeometry = next; });
  });
  return ui.flowGeometry;
}
function FlowMap({ stages, moves, problem }: { stages: FlowRow[]; moves: PanelRows['flow_moves'][]; problem: string }) {
  const map = useRef<HTMLDivElement>(null);
  const geometry = useFlowGeometry(map, !problem);
  const maximum = Math.max(1, ...stages.flatMap((row) => readFlowBlocks(row).map(([, ms]) => ms)));
  const worst = readWorstStage(stages);
  const keys = [...stages.map((row) => row.stage), 'done'];
  const setStages = (node: HTMLDivElement | null) => { map.current = node; node?.style.setProperty('--flow-stages', String(stages.length)); };
  if (problem) return <div id="flow-map" className="flow-map" ref={map}><p className="empty">{problem}</p></div>;
  return <div id="flow-map" className="flow-map" ref={setStages}>
    {stages.map((row) => <FlowStage key={row.stage} row={row} maximum={maximum} worst={worst} />)}
    <div className="flow-stage flow-done">{names.columns.Done ?? 'Done'}</div>
    {geometry && geometry.boxes.length === keys.length ? <FlowLines geometry={geometry} keys={keys} moves={moves} /> : null}
  </div>;
}
export function FlowView({ hidden }: { hidden: boolean }) {
  const coverage = readRow('delivery_coverage');
  const stagePanel = readSelected('flow_stages');
  const movePanel = readSelected('flow_moves');
  const problem = readFlowProblem(stagePanel, movePanel, coverage.row?.since === null);
  return <main id="flow" className="flow view" {...TABPANEL} aria-labelledby="flow-tab" hidden={hidden}>
    <div className="analytics-toolbar"><PeriodButtons label="Flow period" /><div className="legend flow-legend"><span className="worst-color">Most waiting for a worker</span><span className="back-color">Sent back</span></div><span id="flow-coverage" className="muted clipped">{readDeliveryCoverage(coverage)}</span></div>
    <section className="panel flow-panel" aria-label="Card flow"><FlowMap stages={stagePanel.rows ?? []} moves={movePanel.rows ?? []} problem={problem} /></section>
  </main>;
}
