import { PublicLink } from '../links';
import type { Snapshot } from '../types';

type Card = NonNullable<NonNullable<Snapshot['github']['value']>['cards']['value']>[number];

function Cards({ cards }: { cards: Card[] }) {
  const built = cards.filter((card) => card.build !== null);
  if (built.length === 0) return <p className="muted">No other builds in testing.</p>;
  return <ul id="testing-builds" className="home-builds">{built.map((card) => <li key={card.issue}>
    <PublicLink text={`#${card.issue} ${card.title}`} href={card.build as string} itemKey={`build-${card.issue}`} />
  </li>)}</ul>;
}
export function Builds({ candidateUrl, cards, unavailable }: { candidateUrl: string | null; cards: Card[] | null; unavailable: boolean }) {
  return <section id="testing" className="panel home-group home-testing">
    <div className="heading"><h2>In testing</h2></div>
    {unavailable ? <p id="testing-unavailable" className="muted">Builds in testing are unavailable right now.</p> : <>
      <div className="home-links">{candidateUrl ? <PublicLink text="Play the release candidate" href={candidateUrl} itemKey="candidate-link" /> : <span id="candidate-none" className="muted">No release candidate right now.</span>}</div>
      {cards === null ? <p id="testing-cards-unavailable" className="muted">Cards in testing are unavailable right now.</p> : <Cards cards={cards} />}
    </>}
  </section>;
}
