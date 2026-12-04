import { explain } from './explain';
import { formatCount } from './format';
import { names } from './labels';
import { readSize } from './dom';
import type { PanelRows } from './types';

export type FlowBox = { left: number; right: number; top: number; bottom: number; width: number };
export type FlowGeometry = { boxes: FlowBox[]; above: number; below: number; width: number; height: number };
type Move = PanelRows['flow_moves'];
type Kind = 'next' | 'back' | 'skip';

const KINDS: Kind[] = ['next', 'back', 'skip'];

function readFlowBox(map: HTMLElement, node: Element): FlowBox {
  const outer = map.getBoundingClientRect();
  const rect = node.getBoundingClientRect();
  return { left: rect.left - outer.left, right: rect.right - outer.left, top: rect.top - outer.top, bottom: rect.bottom - outer.top, width: rect.width };
}
export function measureFlow(map: HTMLElement): FlowGeometry {
  const boxes = [...map.querySelectorAll(':scope > .flow-stage')].map((node) => readFlowBox(map, node));
  return { boxes, above: boxes[0].top, below: map.clientHeight - boxes[0].bottom, width: map.clientWidth, height: map.clientHeight };
}
function readArc(from: FlowBox, to: FlowBox, back: boolean, reach: number) {
  const x1 = from.left + 0.65 * from.width;
  const x2 = to.left + 0.35 * to.width;
  const y1 = back ? from.bottom : from.top;
  const y2 = back ? to.bottom : to.top;
  const bend = back ? reach : -reach;
  return { d: `M${x1} ${y1}C${x1} ${y1 + bend} ${x2} ${y1 + bend} ${x2} ${y2}`, x: (x1 + x2) / 2, y: y1 + 0.75 * bend };
}
function Count({ x, y, move }: { x: number; y: number; move: Move }) {
  const to = move.to_stage === 'done' ? names.columns.Done : names.dwell[move.to_stage];
  const detail = explain([['Moves', formatCount(move.moves)]], `${names.dwell[move.from_stage]} to ${to}`);
  return <text x={x} y={y} text-anchor="middle" dominant-baseline="middle" data-explain={detail}>{String(move.moves)}</text>;
}
function readKind(start: number, end: number): Kind {
  if (end === start + 1) return 'next';
  return end < start ? 'back' : 'skip';
}
function FlowMove({ move, geometry, keys, heaviest }: { move: Move; geometry: FlowGeometry; keys: string[]; heaviest: number }) {
  const start = keys.indexOf(move.from_stage);
  const end = keys.indexOf(move.to_stage);
  const kind = readKind(start, end);
  const width = 1 + 3 * move.moves / heaviest;
  const [from, to] = [geometry.boxes[start], geometry.boxes[end]];
  if (kind === 'next') {
    const y = (from.top + from.bottom) / 2;
    return <g class={`flow-move ${kind}`}><path d={`M${from.right} ${y}L${to.left} ${y}`} stroke-width={width} marker-end="url(#flow-head-next)" /><Count x={(from.right + to.left) / 2} y={y - readSize('--space-6')} move={move} /></g>;
  }
  const reach = (kind === 'back' ? geometry.below : geometry.above) * (0.2 + 0.7 * (Math.abs(end - start) - 1) / (keys.length - 2));
  const arc = readArc(from, to, kind === 'back', reach);
  return <g class={`flow-move ${kind}`}><path d={arc.d} stroke-width={width} marker-end={`url(#flow-head-${kind})`} /><Count x={arc.x} y={arc.y} move={move} /></g>;
}
function Heads() {
  return <defs>{KINDS.map((kind) => <marker key={kind} id={`flow-head-${kind}`} viewBox="0 0 10 10" refX={9} refY={5} markerWidth={8} markerHeight={8} markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L10 5L0 10z" class={`flow-head ${kind}`} /></marker>)}</defs>;
}
export function FlowLines({ geometry, keys, moves }: { geometry: FlowGeometry; keys: string[]; moves: Move[] }) {
  const heaviest = Math.max(1, ...moves.map((move) => move.moves));
  return <svg width={geometry.width} height={geometry.height} role="group" aria-label="Card moves" class="flow-lines"><Heads />{moves.map((move) => <FlowMove key={`${move.from_stage}-${move.to_stage}`} move={move} geometry={geometry} keys={keys} heaviest={heaviest} />)}</svg>;
}
