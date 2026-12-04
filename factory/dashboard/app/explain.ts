import type { DetailRows } from './types';

export function explain(rows: DetailRows, note = ''): string | undefined {
  return rows.length || note ? JSON.stringify({ rows, note }) : undefined;
}
