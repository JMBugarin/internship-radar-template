/** Provider-specific requisition keys from employer URLs (SPEC 6.2). */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function segs(u: URL): string[] {
  return u.pathname.split('/').filter(Boolean).map((s) => decodeURIComponentSafe(s));
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function after(parts: string[], marker: string): string | undefined {
  const i = parts.findIndex((p) => p.toLowerCase() === marker);
  return i >= 0 ? parts[i + 1] : undefined;
}

export function requisitionKey(raw: string): string | undefined {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return undefined;
  }
  const host = u.host.toLowerCase();
  const p = segs(u);
  const q = (k: string) => u.searchParams.get(k) ?? undefined;

  const gh = q('gh_jid') ?? (/greenhouse\.io$/.test(host) ? q('token') : undefined);
  if (gh && /^\d+$/.test(gh)) return `greenhouse:${gh}`;

  if (/(^|\.)myworkdayjobs\.com$|(^|\.)myworkdaysite\.com$/.test(host)) {
    const last = p[p.length - 1];
    if (!last) return undefined;
    const i = last.lastIndexOf('_');
    const id = i >= 0 ? last.slice(i + 1) : undefined;
    if (id && /^[A-Za-z0-9-]{3,}$/.test(id) && /\d/.test(id)) return `workday:${host}:${id.toUpperCase()}`;
    return undefined;
  }
  if (/(^|\.)greenhouse\.io$/.test(host)) {
    const id = after(p, 'jobs');
    if (id && /^\d+$/.test(id)) return `greenhouse:${id}`;
    return undefined;
  }
  if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') {
    const id = p[1];
    if (id && UUID.test(id)) return `lever:${id.toLowerCase()}`;
    return undefined;
  }
  if (host === 'jobs.ashbyhq.com') {
    const id = p[1];
    if (id && UUID.test(id)) return `ashby:${id.toLowerCase()}`;
    return undefined;
  }
  if (/(^|\.)icims\.com$/.test(host)) {
    const id = after(p, 'jobs');
    if (id && /^\d+$/.test(id)) return `icims:${host}:${id}`;
    return undefined;
  }
  if (/(^|\.)oraclecloud\.com$/.test(host)) {
    const id = after(p, 'job');
    if (id && /^[A-Za-z0-9-]+$/.test(id) && /\d/.test(id)) return `oracle:${host}:${id}`;
    return undefined;
  }
  if (/(^|\.)smartrecruiters\.com$/.test(host)) {
    for (const s of p) {
      const m = s.match(/^(\d{6,})/);
      if (m) return `smartrecruiters:${m[1]}`;
    }
    return undefined;
  }
  if (host === 'amazon.jobs' || host === 'www.amazon.jobs') {
    const id = after(p, 'jobs');
    if (id && /^\d+$/.test(id)) return `amazon:${id}`;
    return undefined;
  }
  if (/(^|\.)metacareers\.com$/.test(host)) {
    const id = after(p, 'jobs') ?? q('id');
    if (id && /^\d+$/.test(id)) return `meta:${id}`;
    return undefined;
  }
  if ((host === 'www.google.com' || host === 'google.com' || host === 'careers.google.com') && /careers/.test(u.pathname)) {
    const seg = after(p, 'results');
    const m = seg?.match(/^(\d{6,})/);
    if (m) return `google:${m[1]}`;
    return undefined;
  }
  if (/(^|\.)careers\.microsoft\.com$/.test(host)) {
    const id = after(p, 'job');
    if (id && /^\d+$/.test(id)) return `microsoft:${id}`;
    return undefined;
  }
  if (host === 'www.tesla.com' || host === 'tesla.com') {
    const id = after(p, 'job');
    if (id && /^\d+$/.test(id)) return `tesla:${id}`;
    return undefined;
  }
  if (host === 'jobs.apple.com') {
    const id = after(p, 'details');
    const m = id?.match(/^(\d{6,})/);
    if (m) return `apple:${m[1]}`;
    return undefined;
  }
  if (/(^|\.)eightfold\.ai$/.test(host)) {
    const id = after(p, 'job') ?? q('pid');
    if (id && /^\d+$/.test(id)) return `eightfold:${host}:${id}`;
    return undefined;
  }
  if (/(^|\.)ultipro\.com$/.test(host)) {
    const id = q('opportunityId');
    if (id && UUID.test(id)) return `ukg:${id.toLowerCase()}`;
    return undefined;
  }
  if (host === 'ats.rippling.com') {
    const id = after(p, 'jobs');
    if (id && UUID.test(id)) return `rippling:${id.toLowerCase()}`;
    return undefined;
  }
  if (host === 'apply.workable.com') {
    const id = after(p, 'j');
    if (id && /^[A-Za-z0-9]{6,}$/.test(id)) return `workable:${id.toUpperCase()}`;
    return undefined;
  }
  if (host === 'jobs.jobvite.com') {
    const id = after(p, 'job');
    if (id && /^[A-Za-z0-9]{6,}$/.test(id)) return `jobvite:${id}`;
    return undefined;
  }
  if (host === 'higher.gs.com') {
    const id = after(p, 'roles');
    if (id && /^\d+$/.test(id)) return `goldman:${id}`;
    return undefined;
  }
  if (q('ats') === 'successfactors') {
    const last = p[p.length - 1];
    if (last && /^\d{6,}$/.test(last)) return `successfactors:${host}:${last}`;
    return undefined;
  }
  if (/(^|\.)lifeattiktok\.com$|(^|\.)joinbytedance\.com$|^jobs\.bytedance\.com$/.test(host)) {
    const id = after(p, 'search') ?? after(p, 'position');
    if (id && /^\d+$/.test(id)) return `bytedance:${id}`;
    return undefined;
  }
  return undefined;
}
