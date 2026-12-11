import type { Item } from '../../lib/api-types.js';
import type { Platform, Specialty } from '../../lib/types.js';
import { SPECIALTY_LABEL } from '../../lib/types.js';
import { EMPTY, type Filters, isEmpty, platformsIn, statesIn } from '../filters.js';

const ROLES = Object.keys(SPECIALTY_LABEL) as Specialty[];

export function FilterBar(props: { items: readonly Item[]; value: Filters; onChange: (f: Filters) => void }) {
  const { value: f, onChange } = props;
  const states = statesIn(props.items);
  const platforms = platformsIn(props.items);
  const set = (patch: Partial<Filters>) => onChange({ ...f, ...patch });
  const toggleRole = (r: Specialty) => set({ roles: f.roles.includes(r) ? f.roles.filter((x) => x !== r) : [...f.roles, r] });

  return (
    <section class="filters" aria-label="Filters">
      <input
        type="search"
        class="search"
        placeholder="Keyword: company, title, place"
        value={f.q}
        onInput={(e) => set({ q: (e.target as HTMLInputElement).value })}
        aria-label="Keyword"
      />
      <div class="role-chips" role="group" aria-label="Role">
        {ROLES.map((r) => (
          <button key={r} type="button" class={`chip-btn${f.roles.includes(r) ? ' on' : ''}`} aria-pressed={f.roles.includes(r)} onClick={() => toggleRole(r)}>
            {SPECIALTY_LABEL[r]}
          </button>
        ))}
      </div>
      <div class="filter-row">
        <label>
          <span class="sr-only">State</span>
          <select value={f.state} onChange={(e) => set({ state: (e.target as HTMLSelectElement).value })}>
            <option value="">Any state</option>
            {states.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
            <option value="unlisted">State not listed</option>
          </select>
        </label>
        <label>
          <span class="sr-only">Platform</span>
          <select value={f.platform} onChange={(e) => set({ platform: (e.target as HTMLSelectElement).value as Platform | '' })}>
            <option value="">Any platform</option>
            {platforms.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label class="check">
          <input type="checkbox" checked={f.remote} onChange={(e) => set({ remote: (e.target as HTMLInputElement).checked })} />
          Remote
        </label>
        <label class="check">
          <input type="checkbox" checked={f.fresh} onChange={(e) => set({ fresh: (e.target as HTMLInputElement).checked })} />
          New
        </label>
        <label class="check" title="Leave out watchlist roles past the radar's 72-hour window">
          <input type="checkbox" checked={f.recent} onChange={(e) => set({ recent: (e.target as HTMLInputElement).checked })} />
          Recent only
        </label>
        {!isEmpty(f) && (
          <button type="button" class="btn btn-quiet" onClick={() => onChange(EMPTY)}>
            Clear
          </button>
        )}
      </div>
    </section>
  );
}
