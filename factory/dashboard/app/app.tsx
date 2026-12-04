import { useErrorBoundary, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { AnalyticsView } from './analytics';
import { DeliveryView } from './delivery';
import { EventDialog } from './events';
import { FlowView } from './flow';
import { OverviewView } from './overview';
import { ReleaseDialog } from './release';
import { Skeleton } from './skeleton';
import { Connection, SourceStatus } from './status';
import { subscribe, ui, update } from './store';
import { hideDetail, updateOverflow } from './tooltip';
import type { Tab } from './types';

const TABS: [Tab, string][] = [['overview', 'Overview'], ['analytics', 'Analytics'], ['delivery', 'Delivery'], ['flow', 'Flow']];

function selectTab(tab: Tab): void {
  update(() => { ui.tab = tab; });
  hideDetail();
}
function readNextTab(tab: Tab, key: string): Tab | null {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return null;
  const ids = TABS.map(([id]) => id);
  const index = key === 'Home' ? 0 : key === 'End' ? ids.length - 1 : ids.indexOf(tab) + (key === 'ArrowRight' ? 1 : -1);
  return ids[(index + ids.length) % ids.length];
}
function navigateTabs(event: KeyboardEvent, tab: Tab): void {
  const next = readNextTab(tab, event.key);
  if (next === null) return;
  event.preventDefault();
  selectTab(next);
  document.getElementById(`${next}-tab`)?.focus();
}
function Tabs() {
  return <nav role="tablist" aria-label="Dashboard">{TABS.map(([tab, label]) => {
    const selected = ui.tab === tab;
    return <button key={tab} id={`${tab}-tab`} role="tab" aria-controls={tab} aria-selected={selected} tabIndex={selected ? 0 : -1} onClick={() => selectTab(tab)} onKeyDown={(event) => navigateTabs(event, tab)}>{label}</button>;
  })}</nav>;
}
function Header() {
  return <header><span className="brand">RoaM</span><h1>Factory</h1><Tabs />
    <div className="header-links"><a id="github-link" href={ui.snapshot?.repoUrl}>GitHub</a><a id="play-link" href={ui.snapshot?.playUrl}>Play</a></div><Connection /></header>;
}
function Views() {
  return <>
    <OverviewView hidden={ui.tab !== 'overview'} />
    <AnalyticsView hidden={ui.tab !== 'analytics'} />
    <DeliveryView hidden={ui.tab !== 'delivery'} />
    <FlowView hidden={ui.tab !== 'flow'} />
  </>;
}
export function App() {
  const [, setTick] = useState(0);
  const failedVersion = useRef(-1);
  const [error, resetError] = useErrorBoundary((caught) => {
    console.error('Dashboard render failed', caught);
    failedVersion.current = ui.version;
    ui.failed = true;
  });
  useLayoutEffect(() => subscribe(() => setTick((tick) => tick + 1)), []);
  useLayoutEffect(() => {
    if (error && ui.version !== failedVersion.current) { ui.failed = false; resetError(); }
    updateOverflow();
  });
  const ready = ui.snapshot !== null && !error;
  return <>
    <div className="screen"><Header /><SourceStatus />{ready ? <Views /> : <Skeleton />}</div>
    {ready ? <><ReleaseDialog /><EventDialog /></> : null}
  </>;
}
