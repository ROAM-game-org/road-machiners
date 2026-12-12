import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssetStatusError, AssetUnreachable, BuildGone, DownloadFailed } from '../fetch-asset';
import { WebGLUnavailable } from './webgl';
import { crashText, downloadFailedText, faultKind, isForeignError, noteError, onReport, type CrashContext, type ErrorFacts } from './crash';

const PAGE = 'https://roam-game.online';
const muted: ErrorFacts = { error: null, message: 'Script error.', filename: '', lineno: 0, colno: 0 };

describe('isForeignError', () => {
  it('treats the browser\'s muted error event as foreign', () => {
    expect(isForeignError(muted, PAGE)).toBe(true);
  });

  it('accepts the muted message without its period and in any case', () => {
    expect(isForeignError({ ...muted, message: 'Script error' }, PAGE)).toBe(true);
    expect(isForeignError({ ...muted, message: 'script error.' }, PAGE)).toBe(true);
  });

  it('treats a muted error from another origin as foreign', () => {
    expect(isForeignError({ ...muted, filename: 'https://cdn.example.com/inject.js' }, PAGE)).toBe(true);
  });

  it('keeps a muted message from a page file as the game\'s own', () => {
    expect(isForeignError({ ...muted, filename: `${PAGE}/assets/index.js` }, PAGE)).toBe(false);
  });

  it('keeps an event that carries an error object as the game\'s own', () => {
    expect(isForeignError({ ...muted, error: new Error('Script error.') }, PAGE)).toBe(false);
  });

  it('never guesses from any other message text', () => {
    expect(isForeignError({ ...muted, message: 'Uncaught TypeError: x' }, PAGE)).toBe(false);
  });
});

const context: CrashContext = { version: '0.12.3-abc1234', step: 'loading the map', userAgent: 'Mozilla/5.0 (iPhone) Brave', page: 'https://roam-game.online/dev/?seed=4#x' };

describe('crashText', () => {
  it('lists the message, then the stack, then the details', () => {
    const err = new Error('map fetch failed');
    err.stack = 'Error: map fetch failed\n    at fetchMap (index.js:1:2)';
    const text = crashText(err, null, context);
    expect(text.indexOf('map fetch failed')).toBe(0);
    expect(text.indexOf('at fetchMap')).toBeGreaterThan(0);
    expect(text.indexOf('Version: 0.12.3-abc1234')).toBeGreaterThan(text.indexOf('at fetchMap'));
  });

  it('names the source file, line and column when the event has them', () => {
    const facts: ErrorFacts = { error: null, message: 'boom', filename: 'https://roam-game.online/assets/index.js', lineno: 12, colno: 34 };
    expect(crashText('boom', facts, context)).toContain('Source: https://roam-game.online/assets/index.js:12:34');
  });

  it('gives the version, boot step, browser and page without its query or hash', () => {
    const text = crashText('boom', null, context);
    expect(text).toContain('Version: 0.12.3-abc1234');
    expect(text).toContain('Boot step: loading the map');
    expect(text).toContain('Browser: Mozilla/5.0 (iPhone) Brave');
    expect(text).toContain('Page: https://roam-game.online/dev/');
    expect(text).not.toContain('seed=4');
    expect(text).not.toContain('#x');
  });

  it('prints a reason that is not an Error as text', () => {
    expect(crashText('Script error.', null, context).startsWith('Script error.')).toBe(true);
    expect(crashText(undefined, null, context).startsWith('undefined')).toBe(true);
  });

  it('leaves out the source line when the event names no file', () => {
    expect(crashText('boom', { error: null, message: 'boom', filename: '', lineno: 0, colno: 0 }, context)).not.toContain('Source:');
  });
});

describe('faultKind', () => {
  it('keeps a dropped connection and a missing WebGL off the crash path', () => {
    expect(faultKind(new AssetUnreachable('Map', 'map.bin', 4, new TypeError('Failed to fetch')))).toBe('unreachable');
    expect(faultKind(new WebGLUnavailable(null))).toBe('webgl');
  });

  it('shows the lost files notice for a download that ran out of tries', () => {
    const err = new DownloadFailed('Turn worker', 'turn.js', 6, new Error('Turn worker failed: script did not load or start'));
    expect(faultKind(err)).toBe('lost');
    const text = downloadFailedText(err);
    expect(text.detail).toBe('turn.js\nTurn worker failed: script did not load or start');
    expect([text.title, ...text.lines, text.action].length).toBe(4);
  });

  it('treats any other error as a fault', () => {
    expect(faultKind(new Error('Map file map.bin failed to load: HTTP 404'))).toBe('fault');
  });
});

describe('noteError', () => {
  it('sends the error to the report sinks and shows no crash screen', () => {
    const sink = vi.fn();
    onReport(sink);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const err = new Error('stand-in');
    noteError(err);
    expect(sink).toHaveBeenCalledWith(err);
  });

  it('only warns for a file that never arrived, also from a replaced build', () => {
    const sink = vi.fn();
    onReport(sink);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    noteError(new AssetUnreachable('Model', 'truck.glb', 4, 'offline'));
    noteError(new BuildGone('Model', 'truck.glb', 1, new AssetStatusError('HTTP 403', 403), 'https://game/'));
    expect(sink).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

function pageStandIn() {
  const element = () => ({ className: '', textContent: '', firstChild: null, append() {}, appendChild() {}, replaceChildren() {}, addEventListener() {}, focus() {} });
  return {
    document: { createElement: element, createTextNode: () => ({}), body: element() },
    location: { origin: 'https://roam-game.online', href: 'https://roam-game.online/', reload() {} },
  };
}

async function freshCrash() {
  vi.resetModules();
  const page = pageStandIn();
  vi.stubGlobal('document', page.document);
  vi.stubGlobal('location', page.location);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const crash = await import('./crash');
  const webgl = await import('./webgl');
  const fetchAsset = await import('../fetch-asset');
  const stops = vi.fn();
  const sink = vi.fn();
  crash.onBootStopped(stops);
  crash.onReport(sink);
  return { ...crash, ...webgl, ...fetchAsset, stops, sink };
}

describe('a screen that ends the boot', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('stops the boot once on the no-WebGL notice', async () => {
    const crash = await freshCrash();
    crash.reportError(new crash.WebGLUnavailable('no adapter'));
    crash.reportError(new crash.WebGLUnavailable('no adapter'));

    expect(crash.stops).toHaveBeenCalledTimes(1);
  });

  it('stops the boot on the lost files notice', async () => {
    const crash = await freshCrash();
    crash.reportError(new crash.DownloadFailed('Map', 'maps/icarus.bin', 4, new Error('offline')));

    expect(crash.stops).toHaveBeenCalledTimes(1);
  });

  it('stops the boot before a reload the game asked for, so the next start finds no unfinished boot', async () => {
    const crash = await freshCrash();
    const order: string[] = [];
    crash.stops.mockImplementation(() => order.push('stopped'));
    vi.spyOn(location, 'reload').mockImplementation(() => void order.push('reloaded'));

    crash.reloadPage();

    expect(order).toEqual(['stopped', 'reloaded']);
  });

  it('stops the boot on the crash screen', async () => {
    const crash = await freshCrash();
    crash.reportError(new Error('broken'));

    expect(crash.stops).toHaveBeenCalledTimes(1);
  });

  it('tells the start of a thrown error and not of one the game reported and went on from', async () => {
    const crash = await freshCrash();
    const failed = vi.fn();
    crash.onBootFailed(failed);
    crash.reportError(new Error('a sound would not decode'));
    expect(failed).not.toHaveBeenCalled();
    const lost = new crash.WebGLUnavailable('the WebGL context was lost and not restored', { lost: true });
    crash.reportError(lost);
    expect(failed).toHaveBeenCalledWith(lost);
  });

  it('reports a lost context once and a missing WebGL never', async () => {
    const crash = await freshCrash();
    const lost = new crash.WebGLUnavailable('the WebGL context was lost and not restored', { lost: true });
    crash.reportError(new crash.WebGLUnavailable('no adapter'));
    crash.reportError(lost);
    crash.reportError(lost);

    expect(crash.sink).toHaveBeenCalledTimes(1);
    expect(crash.sink).toHaveBeenCalledWith(lost);
  });
});
