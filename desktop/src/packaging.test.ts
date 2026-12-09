import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const desktopFile = (...parts: string[]): string => readFileSync(join(__dirname, '..', ...parts), 'utf8');

describe('packaging', () => {
  it('imports the game version module through a file URL so Windows drive letters work', () => {
    const imports = desktopFile('scripts', 'game-version.mjs').match(/import\([^\n]*\)/g) ?? [];
    expect(imports.length).toBeGreaterThan(0);
    for (const call of imports) {
      expect(call).toMatch(/^import\(pathToFileURL\(.+\)\.href\)$/);
    }
  });

  it('names the GitHub publish target so electron-builder can compute update info', () => {
    const config = desktopFile('electron-builder.yml');
    const publish = config.match(/^publish:\n((?: {2}.*\n?)+)/m)?.[1] ?? '';
    expect(publish).toMatch(/^ {2}provider: github$/m);
    expect(publish).toMatch(/^ {2}owner: \S+$/m);
    expect(publish).toMatch(/^ {2}repo: \S+$/m);
  });
});
