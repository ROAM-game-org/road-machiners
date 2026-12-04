import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { explain } from './explain';
import { setCapacity, ui, update } from './store';

type Paged<T> = { visible: T[]; controls: ComponentChildren };

function PageButton({ label, pageKey, disabled, change }: { label: 'Previous' | 'Next'; pageKey: string; disabled: boolean; change: number }) {
  const note = label === 'Previous' ? 'First page' : 'Last page';
  const turn = () => { if (!disabled) update(() => ui.pages.set(pageKey, (ui.pages.get(pageKey) ?? 0) + change)); };
  return <button aria-label={`${label} ${pageKey.replaceAll('-', ' ')}`} data-key={`${pageKey}-${label}`} aria-disabled={disabled} data-explain={disabled ? explain([], note) : undefined} onClick={turn}>{label}</button>;
}
export function paginate<T>(pageKey: string, rows: T[], capacity: number): Paged<T> {
  const size = Math.max(1, capacity);
  const last = Math.max(0, Math.ceil(rows.length / size) - 1);
  const page = Math.min(ui.pages.get(pageKey) ?? 0, last);
  ui.pages.set(pageKey, page);
  const range = `${page * size + 1}–${Math.min((page + 1) * size, rows.length)} / ${rows.length}`;
  const controls = rows.length > size ? [
    <PageButton key="previous" label="Previous" pageKey={pageKey} disabled={page === 0} change={-1} />,
    <span key="range">{range}</span>,
    <PageButton key="next" label="Next" pageKey={pageKey} disabled={page === last} change={1} />,
  ] : [];
  return { visible: rows.slice(page * size, (page + 1) * size), controls };
}
export function readCapacity(key: string): number { return ui.capacities.get(key) ?? 1; }
export function useMeasuredCapacity(key: string, ref: { current: HTMLElement | null }, measure: (node: HTMLElement) => number): void {
  useLayoutEffect(() => {
    const node = ref.current;
    if (node?.getClientRects().length) setCapacity(key, measure(node));
  });
}
export function readTableCapacity(zone: HTMLElement): number {
  const head = zone.querySelector('thead');
  if (!head) throw new Error('Table zone has no header');
  const header = head.getBoundingClientRect().height;
  const row = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row-height'));
  return Math.max(1, Math.floor((zone.clientHeight - header) / row));
}
export function readDialogCapacity(list: HTMLElement): number {
  const row = parseFloat(getComputedStyle(list).getPropertyValue('--dialog-row-height'));
  if (!Number.isFinite(row) || row <= 0) throw new Error('Invalid dialog row height');
  return Math.max(1, Math.floor(list.clientHeight / row));
}
export function useZone(key: string) {
  const ref = useRef<HTMLDivElement>(null);
  useMeasuredCapacity(key, ref, readTableCapacity);
  return { ref, capacity: readCapacity(key) };
}
export function EmptyRow({ text, columns }: { text: string; columns: number }) {
  return <tr><td className="muted" colSpan={columns}>{text}</td></tr>;
}
export function Rows<T>({ rows, render, empty, columns }: { rows: T[]; render: (row: T) => ComponentChildren; empty: string; columns: number }) {
  return <>{rows.length ? rows.map(render) : <EmptyRow text={empty} columns={columns} />}</>;
}
