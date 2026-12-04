import { ui, update } from './store';
import type { Days } from './types';

const PERIODS: [Days, string][] = [[1, '24 hours'], [7, '7 days'], [30, '30 days']];

export function PeriodButtons({ label, id }: { label: string; id?: string }) {
  const choose = (days: Days) => update(() => { ui.days = days; ui.pages.clear(); });
  return <div role="group" aria-label={label} id={id}>{PERIODS.map(([days, text]) => <button key={days} data-days={days} aria-pressed={ui.days === days} onClick={() => choose(days)}>{text}</button>)}</div>;
}
export function ChoiceButtons({ label, attribute, choices, current, choose }: { label: string; attribute: 'data-grouping' | 'data-metric'; choices: [string, string][]; current: string; choose: (value: string) => void }) {
  return <div role="group" aria-label={label}>{choices.map(([value, text]) => <button key={value} {...{ [attribute]: value }} aria-pressed={current === value} onClick={() => choose(value)}>{text}</button>)}</div>;
}
