import { useEffect, useState } from 'preact/hooks';
import { PublicLink } from '../links';
import type { Snapshot } from '../types';
import { Builds } from './builds';
import { Channel } from './channel';
import { OpenNotes } from './open-notes';

type Load = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; snapshot: Snapshot };

async function readSnapshot(): Promise<Snapshot> {
  const response = await fetch('/factory/api/snapshot');
  if (!response.ok) throw new Error(`Snapshot answered ${response.status}`);
  return await response.json() as Snapshot;
}
function Header({ snapshot }: { snapshot: Snapshot | null }) {
  return <header><span className="brand">RoaM</span><h1>Wasteland truck RPG</h1>
    <div className="header-links">{snapshot ? <PublicLink text="GitHub" href={snapshot.repoUrl} /> : null}<a href="/factory/">Factory</a></div></header>;
}
function readSite(snapshot: Snapshot) { return snapshot.operations.value?.site ?? null; }
function readCards(snapshot: Snapshot) { return snapshot.github.value?.cards.value ?? null; }
function Body({ snapshot }: { snapshot: Snapshot }) {
  const site = readSite(snapshot);
  const unavailable = snapshot.operations.value === null;
  return <main className="home-groups">
    <Channel id="release" heading="Release" playUrl={snapshot.playUrl} site={site} channel="main" unavailable={unavailable} />
    <Channel id="dev" heading="Dev" playUrl={site?.devUrl ?? null} site={site} channel="dev" unavailable={unavailable} />
    <Builds candidateUrl={snapshot.operations.value?.candidateUrl ?? null} cards={readCards(snapshot)} unavailable={unavailable} />
    <OpenNotes />
  </main>;
}
export function Home() {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  useEffect(() => {
    readSnapshot().then((snapshot) => setLoad({ state: 'ready', snapshot }), (error) => { console.error('Home snapshot failed', error); setLoad({ state: 'failed' }); });
  }, []);
  return <div className="home">
    <Header snapshot={load.state === 'ready' ? load.snapshot : null} />
    {load.state === 'ready' ? <Body snapshot={load.snapshot} /> : null}
    {load.state === 'loading' ? <p id="home-status" className="muted">Loading builds</p> : null}
    {load.state === 'failed' ? <p id="home-status" className="bad">The builds did not load. Reload the page to try again.</p> : null}
  </div>;
}
