export function spreadOverSecond(ids: string[], steps: number): Map<number, string[]> {
  if (!Number.isInteger(steps) || steps < 1) throw new Error(`A second needs a whole number of steps, got ${steps}`);
  const sorted = [...ids].sort();
  const schedule = new Map<number, string[]>();
  sorted.forEach((id, i) => {
    const step = Math.floor((i * steps) / sorted.length);
    const at = schedule.get(step);
    if (at) at.push(id);
    else schedule.set(step, [id]);
  });
  return schedule;
}
