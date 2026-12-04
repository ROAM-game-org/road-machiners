import { render } from 'preact';
import '../dashboard.css';
import { App } from './app';
import { startStream } from './stream';
import { update } from './store';
import { hideDetail, installTooltip } from './tooltip';

const root = document.getElementById('app');
if (!root) throw new Error('Missing app root');
render(<App />, root);
installTooltip();
window.addEventListener('resize', () => { hideDetail(); update(() => undefined); });
void document.fonts.ready.then(() => update(() => undefined));
const stream = startStream();
window.addEventListener('pagehide', () => stream.close());
