export type LaunchEnv = Readonly<Record<string, string | undefined>>;
export type Size = Readonly<{ width: number; height: number }>;

export const WINDOW: Size = { width: 1440, height: 900 };

export function startsFullscreen(env: LaunchEnv, argv: readonly string[], screen: Size): boolean {
  if (argv.includes('--windowed')) return false;
  return argv.includes('--fullscreen') || env.SteamDeck === '1' || env.SteamGamepadUI === '1' || !fits(WINDOW, screen);
}

function fits(window: Size, screen: Size): boolean {
  return window.width <= screen.width && window.height <= screen.height;
}
