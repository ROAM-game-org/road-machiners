export const SLICE: unique symbol = Symbol("slice");

export type Piece = string | typeof SLICE;

export function runNow<T>(pieces: Iterator<unknown, T>): T {
  for (let step = pieces.next(); ; step = pieces.next()) if (step.done) return step.value;
}

export async function runStepped<T>(pieces: Iterator<Piece, T>, before: (name: string) => Promise<void>, slice: () => Promise<void>): Promise<T> {
  for (let step = pieces.next(); ; step = pieces.next()) {
    if (step.done) return step.value;
    await (step.value === SLICE ? slice() : before(step.value));
  }
}

export function* sliced<T>(steps: Iterator<void, T>): Generator<typeof SLICE, T> {
  for (let step = steps.next(); ; step = steps.next()) {
    if (step.done) return step.value;
    yield SLICE;
  }
}
