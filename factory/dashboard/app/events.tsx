import { useRef } from 'preact/hooks';
import { Dialog, isOpen, openDialog } from './dialog';
import { explain } from './explain';
import { formatStamp } from './format';
import { names } from './labels';
import { IssueLink } from './links';
import { paginate, readCapacity, readDialogCapacity, useMeasuredCapacity } from './pager';
import { readPanel } from './read';
import { readSnapshot } from './store';
import type { PanelRows, PanelState } from './types';

type EventRow = PanelRows['activity'];

function readEvents(): PanelState<'activity'> {
  const events = readPanel('activity', 30);
  return readSnapshot().analytics.value ? events : { rows: null, problem: 'Events unavailable' };
}
function formatEventText(event: EventRow): string { return `${names.stages[event.stage]} ${names.outcomes[event.outcome].toLowerCase()}`; }
function EventItem({ event }: { event: EventRow }) {
  return <div className="event"><time data-explain={explain([['At', formatStamp(event.at)]])}>{event.at.slice(11, 16)}</time><span>{formatEventText(event)}</span>
    {event.issue !== null ? <>{' '}<IssueLink text={`#${event.issue}`} issue={event.issue} /></> : null}</div>;
}
function DialogEvent({ event }: { event: EventRow }) {
  return <div className="event-row"><time dateTime={event.at}>{formatStamp(event.at)}</time><span>{formatEventText(event)}</span>
    {event.issue !== null ? <IssueLink text={`#${event.issue}`} issue={event.issue} itemKey={`${event.at}-${event.stage}-${event.issue}`} /> : null}</div>;
}
function measureEventCapacity(log: HTMLElement): number {
  const width = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--event-width'));
  return Math.max(1, Math.floor(log.clientWidth / width));
}
export function EventLog() {
  const events = readEvents();
  const log = useRef<HTMLDivElement>(null);
  useMeasuredCapacity('event', log, measureEventCapacity);
  const { visible, controls } = paginate('event', events.rows ?? [], readCapacity('event'));
  return <section className="events"><h2>Event log</h2>
    <div id="event-log" className="event-items" ref={log}>{visible.length ? visible.map((event, index) => <EventItem key={index} event={event} />) : <span className="muted">{events.rows ? 'No recorded events' : events.problem}</span>}</div>
    <div id="event-pages" className="pager">{controls}</div>
    <button type="button" className="expand" aria-label="Expand event log" onClick={() => openDialog('event-dialog')}>Expand</button></section>;
}
function readDialogPage(open: boolean, rows: EventRow[]) {
  return open ? paginate('event-dialog', rows, readCapacity('event-dialog')) : { visible: [], controls: null };
}
function DialogEvents({ events, visible }: { events: PanelState<'activity'>; visible: EventRow[] }) {
  if (visible.length) return <>{visible.map((event, index) => <DialogEvent key={index} event={event} />)}</>;
  return <p className="empty">{events.rows ? 'No recorded events' : events.problem}</p>;
}
export function EventDialog() {
  const events = readEvents();
  const list = useRef<HTMLDivElement>(null);
  useMeasuredCapacity('event-dialog', list, readDialogCapacity);
  const open = isOpen('event-dialog');
  const { visible, controls } = readDialogPage(open, events.rows ?? []);
  return <Dialog id="event-dialog" heading="Event log" count={open && events.rows ? `${events.rows.length} events` : ''} closeLabel="Close event log">
    <div id="event-dialog-rows" className="dialog-list" ref={list}>{open ? <DialogEvents events={events} visible={visible} /> : null}</div>
    <div id="event-dialog-pages" className="pager">{controls}</div>
  </Dialog>;
}
