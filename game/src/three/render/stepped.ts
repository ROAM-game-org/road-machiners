export const SLICE: unique symbol = Symbol("slice");

export type Piece = string | typeof SLICE;

export function runNow<T>(pieces: Iterator<unknown, T>): T {
  for (let step = pieces.next(); ; step = pieces.next()) if (step.done) return step.value;
}

export type PieceTimer = { now: () => number; took: (piece: string, ms: number) => void };

function timedNext<T>(pieces: Iterator<Piece, T>, piece: string, timer: PieceTimer | undefined): IteratorResult<Piece, T> {
  if (!timer) return pieces.next();
  const startedAt = timer.now();
  const step = pieces.next();
  timer.took(piece, timer.now() - startedAt);
  return step;
}

export async function runStepped<T>(pieces: Iterator<Piece, T>, before: (name: string) => Promise<void>, slice: () => Promise<void>, timer?: PieceTimer): Promise<T> {
  let piece = '';
  for (let step = timedNext(pieces, piece, timer); ; step = timedNext(pieces, piece, timer)) {
    if (step.done) return step.value;
    if (step.value !== SLICE) piece = step.value;
    await (step.value === SLICE ? slice() : before(step.value));
  }
}

export function* sliced<T>(steps: Iterator<void, T>): Generator<typeof SLICE, T> {
  for (let step = steps.next(); ; step = steps.next()) {
    if (step.done) return step.value;
    yield SLICE;
  }
}
