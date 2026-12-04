import { TABPANEL } from './tabpanel';
import { EventLog } from './events';
import { ReleasePanel } from './release';
import { Funnel, ManagerPanel, MergeQueue, ServerPanel } from './sidebar';
import { WorkersPanel } from './workers';

export function OverviewView({ hidden }: { hidden: boolean }) {
  return <main id="overview" className="overview view" {...TABPANEL} aria-labelledby="overview-tab" hidden={hidden}>
    <EventLog />
    <div className="workspace"><WorkersPanel /><div className="sidebar"><Funnel /><MergeQueue /><ReleasePanel /><ManagerPanel /><ServerPanel /></div></div>
  </main>;
}
