export function buildGame(outDir: string, extraArgs?: string[]): string;
export function startPreview(outDir: string, options?: { stdio?: 'inherit' | 'ignore' }): Promise<{ url: string; stop: () => void }>;
