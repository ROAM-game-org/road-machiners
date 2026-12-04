import { Dialog, isOpen, openDialog } from './dialog';
import { IssueLink, getIssueUrl } from './links';
import { paginate, readCapacity, readDialogCapacity, useMeasuredCapacity } from './pager';
import { readLive, readOperations } from './read';
import { readSnapshot } from './store';
import type { Release } from './types';
import { useRef } from 'preact/hooks';

type Feature = Release['features'][number];

function readRelease(): Release | null {
  const features = readOperations()?.features;
  return features ? { features } : null;
}
function formatReleaseGate(): string {
  const gate = readLive()?.scheduler?.release;
  if (readOperations()?.release === null) return 'Release not opened';
  if (!gate) return 'Readiness not checked';
  const labels: Record<string, string> = { unopened: 'Release not opened', 'tracking-missing': 'Tracking issue unavailable', failed: 'Release job failed', playtest: 'Release playtest pending', 'playtest-blocked': 'Release playtest blocked', candidate: 'Candidate build pending', 'ship-approval': 'Needs committee ship approval' };
  return labels[gate.reason];
}
function FeatureItem({ feature }: { feature: Feature }) {
  return <li><IssueLink text={`#${feature.issue} ${feature.title}`} issue={feature.issue} /></li>;
}
function FeatureRows({ features, available }: { features: Feature[]; available: boolean }) {
  if (features.length) return <>{features.map((feature) => <FeatureItem key={feature.issue} feature={feature} />)}</>;
  return <li className="muted">{available ? 'No changes on dev' : 'Contents unavailable'}</li>;
}
function ReleaseActions({ release }: { release: Release | null }) {
  const tracking = readOperations()?.release;
  return <div className="heading-actions">
    <a id="release-link" hidden={release === null} href={tracking ? getIssueUrl(tracking.issue) : `${readSnapshot().repoUrl}/compare/main...dev`}>{tracking ? 'Tracking issue' : 'Compare'}</a>
    <button type="button" className="expand" aria-label="Expand next release" onClick={() => openDialog('release-dialog')}>Expand</button>
  </div>;
}
function CandidateLink() {
  const candidateUrl = readOperations()?.candidateUrl;
  return <a id="candidate-link" hidden={!candidateUrl} href={candidateUrl ?? undefined}>Play candidate</a>;
}
export function ReleasePanel() {
  const release = readRelease();
  const features = release?.features ?? [];
  const { visible, controls } = paginate('release', features, 3);
  return <section className="panel release">
    <div className="heading"><h2>Next release{' '}<span id="release-count" className="muted">{release ? `${features.length} changes` : ''}</span></h2><ReleaseActions release={release} /></div>
    <ul id="release-items" className="release-items"><FeatureRows features={visible} available={release !== null} /></ul>
    <div className="release-gate"><p id="release-gate" className="clamp">{formatReleaseGate()}</p><div id="release-pages" className="pager">{controls}</div><CandidateLink /></div>
  </section>;
}
function readDialogPage(open: boolean, features: Feature[]) {
  return open ? paginate('release-dialog', features, readCapacity('release-dialog')) : { visible: [], controls: null };
}
function readDialogCount(open: boolean, release: Release | null): string {
  return open && release ? `${release.features.length} changes` : '';
}
export function ReleaseDialog() {
  const release = readRelease();
  const features = release?.features ?? [];
  const list = useRef<HTMLOListElement>(null);
  useMeasuredCapacity('release-dialog', list, readDialogCapacity);
  const open = isOpen('release-dialog');
  const { visible, controls } = readDialogPage(open, features);
  return <Dialog id="release-dialog" heading="Next release" count={readDialogCount(open, release)} closeLabel="Close release details">
    <p id="release-dialog-gate" className="muted">{open ? formatReleaseGate() : ''}</p>
    <ol id="release-dialog-rows" className="dialog-list" ref={list}>{open ? <FeatureRows features={visible} available={release !== null} /> : null}</ol>
    <div id="release-dialog-pages" className="pager">{controls}</div>
  </Dialog>;
}
