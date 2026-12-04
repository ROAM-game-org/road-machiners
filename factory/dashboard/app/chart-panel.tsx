import { useLayoutEffect } from 'preact/hooks';
import { ChoiceButtons } from './period';
import { readSelected } from './read';
import { ui, update } from './store';
import { drawUsageChart, readUsageView } from './usage-chart';

export function ChartPanel() {
  const { rows, problem } = readSelected('usage_buckets');
  const view = readUsageView(rows);
  useLayoutEffect(() => { if (ui.tab === 'analytics') drawUsageChart(view); });
  return <section className="panel chart-panel">
    <div className="heading"><h2 id="usage-title">{ui.metric === 'cost' ? 'Spend' : 'Tokens'}</h2><div className="chart-controls">
      <ChoiceButtons label="Chart grouping" attribute="data-grouping" choices={[['stage', 'Stage'], ['model', 'Model']]} current={ui.grouping} choose={(value) => update(() => { ui.grouping = value as 'stage' | 'model'; })} />
      <ChoiceButtons label="Chart metric" attribute="data-metric" choices={[['tokens', 'Tokens'], ['cost', 'Cost']]} current={ui.metric} choose={(value) => update(() => { ui.metric = value as 'cost' | 'tokens'; })} />
    </div></div>
    <div className="usage-chart"><canvas id="usage-chart" role="img" aria-label="Usage by stage or model" /><p id="usage-empty" className="empty" hidden={view.keys.length > 0}>{rows ? 'No recorded usage' : problem}</p></div>
  </section>;
}
