import type { Item } from '../../lib/api-types.js';
import { SOURCE_LABEL, SPECIALTY_LABEL } from '../../lib/types.js';
import { isFresh, isHeld } from '../filters.js';
import { dateOnly, when } from '../format.js';

const MAX_LOCS = 3;

export function Card(props: { item: Item; now: number; onHide?: () => void; onUnhide?: () => void }) {
  const { item, now } = props;
  const fresh = isFresh(item, now);
  const locs = item.locations.slice(0, MAX_LOCS).map((l) => l.text);
  const more = item.locations.length - locs.length;
  return (
    <article class={`card${item.strong ? ' strong' : ''}`} data-oid={item.oid}>
      <header class="card-head">
        <span class="company">{item.company}</span>
        {item.watchlist && <span class="chip chip-watch">Watchlist</span>}
        {fresh && <span class="chip chip-new">New</span>}
        {isHeld(item, now) && (
          <span class="chip chip-held" title="Past the radar's 72-hour window. Shown while a source still lists it because the company is on your watchlist.">
            Still open
          </span>
        )}
        {item.repostOf !== undefined && (
          <span class="chip chip-repost" title={`A closed listing of this role was first posted ${dateOnly(item.repostOf)}.`}>
            Reposted
          </span>
        )}
        {item.fit !== undefined && (
          <span class={`fit${item.strong ? ' fit-strong' : ''}`} title="Fit score from your résumé profile">
            {item.strong ? 'Strong · ' : ''}
            {item.fit}
          </span>
        )}
      </header>
      <h3 class="title">{item.title}</h3>
      <p class="locs">
        {locs.join(' · ')}
        {more > 0 && ` · +${more} more`}
      </p>
      <p class="meta">
        <span>{SPECIALTY_LABEL[item.specialty]}</span>
        <span>{item.platform}</span>
        {item.terms.length > 0 && <span>{item.terms.join(', ')}</span>}
        {item.postedAt !== undefined && <span>{item.repostOf !== undefined ? 'Reposted' : 'Posted'} {dateOnly(item.postedAt)}</span>}
        {item.repostOf !== undefined && <span>First posted {dateOnly(item.repostOf)}</span>}
        <span>Found {when(item.firstSeenAt, now)}</span>
      </p>
      {item.explanation && <p class="why">{item.explanation}</p>}
      {item.flags.length > 0 && (
        <ul class="flags">
          {item.flags.map((f) => (
            <li key={f.code}>{f.text}</li>
          ))}
        </ul>
      )}
      <footer class="card-foot">
        {item.applyUrl ? (
          <a class="btn btn-primary" href={item.applyUrl} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">
            Apply
          </a>
        ) : (
          <span class="nolink">No valid link</span>
        )}
        <span class="sources">{item.sources.map((s) => SOURCE_LABEL[s]).join(' + ')}</span>
        {props.onHide && (
          <button type="button" class="btn btn-quiet" onClick={props.onHide} aria-label={`Hide ${item.company} ${item.title}`}>
            Hide
          </button>
        )}
        {props.onUnhide && (
          <button type="button" class="btn btn-quiet" onClick={props.onUnhide}>
            Unhide
          </button>
        )}
      </footer>
    </article>
  );
}
