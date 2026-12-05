import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { gameVersion } = await import(pathToFileURL(join(root, 'game', 'src', 'version.ts')).href);
process.stdout.write(`${gameVersion(join(root, 'game'))}\n`);
