import { PublicLink } from '../links';
import type { Operations } from '../types';

type Site = Operations['site'];
const SHORT_SHA = 7;
type Props = { id: string; heading: string; playUrl: string | null; site: Site | null; channel: 'main' | 'dev'; unavailable: boolean };

function Installers({ id, site, channel }: { id: string; site: Site; channel: 'main' | 'dev' }) {
  const installer = site.desktop[channel];
  const building = site.building[channel];
  return <>
    {installer ? <>
      <div className="home-links"><PublicLink text="Download for Mac" href={installer.mac} itemKey={`${id}-mac`} /><PublicLink text="Download for Windows" href={installer.windows} itemKey={`${id}-windows`} /></div>
      <p id={`${id}-version`} className="muted">Installer build {installer.sha.slice(0, SHORT_SHA)}, published {installer.at.slice(0, 10)}</p>
    </> : <p id={`${id}-none`} className="muted">No installer is published yet.</p>}
    {building ? <p id={`${id}-building`} className="muted">A new build is on its way.</p> : null}
    {channel === 'dev' ? <p id="dev-manual" className="muted">Dev installs update by hand. Download again for each new build.</p> : null}
  </>;
}
export function Channel({ id, heading, playUrl, site, channel, unavailable }: Props) {
  return <section id={id} className="panel home-group">
    <div className="heading"><h2>{heading}</h2></div>
    <div className="home-links">{playUrl ? <PublicLink text="Play in browser" href={playUrl} itemKey={`${id}-play`} /> : <span id={`${id}-no-web`} className="muted">No browser build yet.</span>}</div>
    {site ? <Installers id={id} site={site} channel={channel} /> : <p id={`${id}-unavailable`} className="muted">{unavailable ? 'Installers are unavailable right now.' : 'No installer is published yet.'}</p>}
  </section>;
}
