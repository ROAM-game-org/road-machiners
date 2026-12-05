export type DeathKind = 'died' | 'left' | 'discarded';
export type Death = { kind: DeathKind; phase: 'boot' | 'play' | null; step: string | null; engine: string; build: string | null; beatAgeS: number | null; memoryMb: number | null; heldMb: number | null };
export function readDeath(report: unknown): Death | null;
export type SlowStart = { step: string | null; seconds: number | null; engine: string };
export function readSlowStart(report: unknown): SlowStart | null;
export function censusOf(deaths: Death[], unread: number, slow?: SlowStart[]): string[];
export function readFolder(folder: string): { files: number; unread: number; deaths: Death[]; slow: SlowStart[] };
