import type { Maybe, Tokens } from './types';

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const money = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' });
const GIB = 1073741824;

export function formatNumber(value: Maybe): string { return value == null ? '—' : compact.format(value); }
export function formatCost(value: Maybe): string { return value == null ? '—' : money.format(value); }
export function formatBytes(value: Maybe): string { return value == null ? '—' : `${(value / GIB).toFixed(1)} GiB`; }
export function formatCount(value: Maybe): string { return value == null ? '—' : value.toLocaleString(); }
export function formatDuration(ms: Maybe): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const minutes = Math.floor(Math.max(0, ms) / 60000);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
export function formatAge(at: string | null | undefined): string {
  if (!at) return 'unknown';
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 1000));
  return seconds < 60 ? '<1m' : formatDuration(seconds * 1000);
}
export function formatStamp(at: string): string { return `${at.slice(0, 16).replace('T', ' ')} UTC`; }
export function formatRate(part: number, whole: number): string { return whole ? `${Math.round(100 * part / whole)}%` : '—'; }
export function formatMemory(value: Maybe): string {
  if (value == null) return '—';
  if (value > 0 && value < 1048576) return '<1 MiB';
  return value < GIB ? `${Math.round(value / 1048576)} MiB` : formatBytes(value);
}
export function countInputTokens(tokens: Tokens | null): number | null { return tokens == null ? null : tokens.input + tokens.cacheRead + tokens.cacheWrite; }
export function countTokens(tokens: Tokens | null): number | null {
  const input = countInputTokens(tokens);
  return tokens == null || input === null ? null : input + tokens.output;
}
