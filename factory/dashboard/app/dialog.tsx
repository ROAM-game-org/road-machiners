import type { ComponentChildren } from 'preact';
import { useRef } from 'preact/hooks';
import { getElement } from './dom';
import { ui, update } from './store';
import type { DialogId } from './types';

export function openDialog(id: DialogId): void {
  (getElement(id) as HTMLDialogElement).showModal();
  update(() => { ui.dialog = id; });
}
export function isOpen(id: DialogId): boolean { return ui.dialog === id; }

type DialogProps = { id: DialogId; heading: string; count: string; closeLabel: string; children: ComponentChildren };

export function Dialog({ id, heading, count, closeLabel, children }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closed = () => { if (isOpen(id)) update(() => { ui.dialog = null; }); };
  return <dialog id={id} aria-labelledby={`${id}-title`} ref={dialog} onClose={closed}>
    <div className="dialog-heading"><h2 id={`${id}-title`}>{heading}{' '}<span id={`${id}-count`} className="muted">{count}</span></h2><button type="button" data-close aria-label={closeLabel} onClick={() => dialog.current?.close()}>Close</button></div>
    {children}
  </dialog>;
}
