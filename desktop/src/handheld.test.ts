import { describe, expect, it } from 'vitest';
import { startsFullscreen } from './handheld';

const DESKTOP = { width: 2560, height: 1400 };
const ALLY = { width: 1280, height: 672 };

describe('starting fullscreen', () => {
  it('fills the screen on a Steam Deck and in Steam Big Picture', () => {
    expect(startsFullscreen({ SteamDeck: '1' }, [], DESKTOP)).toBe(true);
    expect(startsFullscreen({ SteamGamepadUI: '1' }, [], DESKTOP)).toBe(true);
  });

  it('fills the screen when launched with --fullscreen', () => {
    expect(startsFullscreen({}, ['--fullscreen'], DESKTOP)).toBe(true);
  });

  it('fills a screen too small for the window, as on a ROG Ally at its default 150% scale', () => {
    expect(startsFullscreen({}, [], ALLY)).toBe(true);
  });

  it('opens a window on a desktop, or when asked for one', () => {
    expect(startsFullscreen({}, [], DESKTOP)).toBe(false);
    expect(startsFullscreen({ SteamDeck: '1' }, ['--windowed'], ALLY)).toBe(false);
  });
});
