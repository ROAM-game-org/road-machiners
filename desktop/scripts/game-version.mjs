import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { gameVersion } = await import(join(root, 'game', 'src', 'version.ts'));
process.stdout.write(`${gameVersion(join(root, 'game'))}\n`);
