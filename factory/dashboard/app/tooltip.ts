import { createNode, getElement, queryAll, readSize } from './dom';
import type { DetailRows } from './types';

type Detail = { rows: DetailRows; note: string };
let detailOwner: HTMLElement | null = null;

export function createDetailNodes(detail: Detail): HTMLElement[] {
  const rows = detail.rows.map(([label, value]) => {
    const row = createNode('div', '', 'tooltip-row');
    row.append(createNode('span', label), createNode('span', value, 'num'));
    return row;
  });
  return detail.note ? [...rows, createNode('p', detail.note, rows.length ? 'muted' : '')] : rows;
}
export function placeDetail(nodes: Node[], anchor: { left: number; bottom: number }): HTMLElement {
  const tooltip = getElement('full-text');
  tooltip.replaceChildren(...nodes);
  tooltip.hidden = false;
  const edge = readSize('--space-4');
  tooltip.style.left = `${Math.max(edge, Math.min(anchor.left, innerWidth - tooltip.offsetWidth - edge))}px`;
  tooltip.style.top = `${Math.max(edge, Math.min(anchor.bottom + readSize('--space-3'), innerHeight - tooltip.offsetHeight - edge))}px`;
  return tooltip;
}
export function hideDetail(): void { getElement('full-text').hidden = true; }
function showDetail(node: HTMLElement | null): void {
  if (!node?.dataset.detail) return;
  const tooltip = placeDetail(createDetailNodes(JSON.parse(node.dataset.detail) as Detail), node.getBoundingClientRect());
  detailOwner = node;
  tooltip.tabIndex = 0;
  node.setAttribute('aria-describedby', tooltip.id);
}
function markTruncation(node: HTMLElement): void {
  const truncated = node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight;
  node.classList.toggle('inspect', truncated);
  if (!truncated) {
    delete node.dataset.detail;
    return node.removeAttribute('tabindex');
  }
  node.dataset.detail = JSON.stringify({ rows: [], note: node.textContent?.trim() ?? '' });
  node.tabIndex = 0;
}
export function updateOverflow(): void {
  for (const node of queryAll('[data-explain],td,th,.event,.merge-items a,.clamp,.clipped,.counter strong,.funnel strong,.server-totals strong,.source-status,.release-items li')) {
    if (!node.getClientRects().length) continue;
    if (!node.dataset.explain) markTruncation(node);
    else { node.dataset.detail = node.dataset.explain; node.tabIndex = 0; }
  }
}
function leaveDetail(event: FocusEvent | MouseEvent): void {
  if (event.relatedTarget !== getElement('full-text')) hideDetail();
}
function handleEscape(): void {
  if (document.querySelector('dialog[open]')) return hideDetail();
  detailOwner?.focus({ preventScroll: true });
  hideDetail();
}
function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') handleEscape();
  const target = event.target as HTMLElement;
  if (event.key === 'Enter' && target.dataset.detail) {
    event.preventDefault();
    showDetail(target);
    getElement('full-text').focus();
  }
}
export function installTooltip(): void {
  document.addEventListener('mouseover', (event) => showDetail((event.target as HTMLElement).closest<HTMLElement>('[data-detail]')));
  document.addEventListener('focusin', (event) => showDetail(event.target as HTMLElement));
  document.addEventListener('mouseout', leaveDetail);
  document.addEventListener('focusout', leaveDetail);
  document.addEventListener('keydown', handleKeydown);
}
