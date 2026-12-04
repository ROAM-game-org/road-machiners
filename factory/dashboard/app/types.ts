import type { PanelRows } from '../../src/dashboard/analytics';
import type { Snapshot } from '../../src/dashboard/snapshot';

export type { PanelRows, Snapshot };
export type Operations = NonNullable<Snapshot['operations']['value']>;
export type Live = NonNullable<Snapshot['live']['value']>;
export type Host = NonNullable<Snapshot['host']['value']>;
export type Job = Operations['jobs'][number];
export type Release = { features: Operations['features'] };
export type DetailRows = [string, string][];
export type Days = 1 | 7 | 30;
export type Tab = 'overview' | 'analytics' | 'delivery' | 'flow';
export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number };
export type Maybe = number | null | undefined;
export type PanelState<K extends keyof PanelRows> = { rows: PanelRows[K][] | null; problem: string };
export type DialogId = 'release-dialog' | 'event-dialog';
