import { describe, expect, it } from 'vitest';
import { reconcileOutbox, reserveAlerts } from '../lib/alerts.js';
import { emptyIdentity, type Card, type IdentityState } from '../lib/identity.js';
import { loadProfile } from '../lib/profile.js';
import type { Delivery, OutboxEntry } from '../lib/store-push.js';
import type { ViewState } from '../lib/store-view.js';
import { PROFILE_B64 } from './helpers/fixtures.js';

const NOW = Date.UTC(2026, 11, 9, 18);
const profile = loadProfile(PROFILE_B64);

function card(oid: string, over: Partial<Card> = {}): Card {
  return {
    oid,
    company: 'Acme',
    title: 'Backend Go Engineer Intern',
    locs: [{ text: 'Seattle, WA', state: 'WA', remote: false, us: true, preferred: true }],
    terms: ['Summer 2027'],
    specialty: 'backend',
    platform: 'Greenhouse',
    sources: ['simplify'],
    members: [`simplify:${oid}`],
    keys: [],
    firstSeenAt: NOW,
    expiresAt: NOW + 72 * 3_600_000,
    flags: ['grad-window'],
    ...over,
  };
}

const view = (over: Partial<ViewState['settings']> = {}): ViewState => ({ settings: { version: 0, watchlist: [], blocklist: [], ...over }, hiddenVersion: 0, actions: [] });
const subs = { h1: { endpoint: 'https://web.push.apple.com/a', keys: { p256dh: 'p', auth: 'a' }, registrationId: 'r1', createdAt: 0 }, h2: { endpoint: 'https://fcm.googleapis.com/b', keys: { p256dh: 'p', auth: 'a' }, registrationId: 'r2', createdAt: 0 } };

function identityWith(...oids: string[]): IdentityState {
  const st = emptyIdentity();
  for (const oid of oids) st.ids[oid] = { kind: 'direct', firstSeenAt: NOW, ageRef: NOW };
  return st;
}

describe('alert reservation (SPEC 10.2)', () => {
  it('reserves one alert per eligible opening with a delivery per device', () => {
    const st = identityWith('a', 'b');
    const ops = reserveAlerts({ cards: [card('a'), card('b')], discoveries: ['a', 'b'], identity: st, view: view(), hidden: new Set(), profile, subs, now: NOW });
    expect(ops).toHaveLength(4);
    expect(new Set(ops.map((o) => (JSON.parse(o.meta) as Delivery).alertId)).size).toBe(2);
    expect(st.ids.a!.alertId).toBeDefined();
    const d = JSON.parse(ops[0]!.meta) as Delivery;
    expect(d.sendBy).toBe(NOW + 24 * 3_600_000);
    expect(d.payload).toEqual({ title: 'New strong match', body: 'Acme: Backend Go Engineer Intern (Seattle, WA)', tag: 'opening-a' });
  });

  it('skips hidden, blocked, Out of State, weak, reserved, subscriber-less and reposted cases', () => {
    const base = { discoveries: ['a'], profile, subs, now: NOW };
    expect(reserveAlerts({ ...base, cards: [card('a')], identity: identityWith('a'), view: view(), hidden: new Set(['a']) })).toEqual([]);
    expect(reserveAlerts({ ...base, cards: [card('a')], identity: identityWith('a'), view: view({ blocklist: ['acme'] }), hidden: new Set() })).toEqual([]);
    const far = card('a', { locs: [{ text: 'Denver, CO', state: 'CO', remote: false, us: true, preferred: false }] });
    expect(reserveAlerts({ ...base, cards: [far], identity: identityWith('a'), view: view(), hidden: new Set() })).toEqual([]);
    expect(reserveAlerts({ ...base, cards: [far], identity: identityWith('a'), view: view({ watchlist: ['Acme'] }), hidden: new Set() })).toHaveLength(2);
    expect(reserveAlerts({ ...base, cards: [card('a', { specialty: 'fullstack', title: 'Web Intern' })], identity: identityWith('a'), view: view(), hidden: new Set() })).toEqual([]);
    const reserved = identityWith('a');
    reserved.ids.a!.alertId = 'x';
    expect(reserveAlerts({ ...base, cards: [card('a')], identity: reserved, view: view(), hidden: new Set() })).toEqual([]);
    expect(reserveAlerts({ ...base, cards: [card('a')], identity: identityWith('a'), view: view(), hidden: new Set(), subs: {} })).toEqual([]);
    expect(reserveAlerts({ ...base, cards: [card('a')], identity: identityWith('a'), view: view(), hidden: new Set(), profile: undefined })).toEqual([]);
    expect(reserveAlerts({ ...base, cards: [card('a', { repostOf: NOW - 30 * 86_400_000 })], identity: identityWith('a'), view: view(), hidden: new Set() })).toEqual([]);
  });
});

function entry(id: string, oid: string, device: string, state: OutboxEntry['state'], reservedAt: number): [string, OutboxEntry] {
  const meta: Delivery = { id, alertId: `al-${oid}`, oid, endpointHash: device, registrationId: 'r', sendBy: NOW + 1, reservedAt };
  return [id, { state, meta, raw: JSON.stringify(meta) }];
}

describe('outbox reconciliation on verified merges (SPEC 10.2)', () => {
  it('keeps the earlier pending delivery per device', () => {
    const outbox = Object.fromEntries([entry('1', 'from', 'dev', 'pending', 1), entry('2', 'to', 'dev', 'pending', 2)]);
    const ops = reconcileOutbox(outbox, [{ from: 'from', to: 'to' }], identityWith('to'));
    expect(ops.find((o) => o.id === '1')).toMatchObject({ state: 'pending' });
    expect(JSON.parse(ops.find((o) => o.id === '1')!.meta).oid).toBe('to');
    expect(ops.find((o) => o.id === '2')).toMatchObject({ state: 'cancelled' });
  });

  it('cancels pending deliveries for a device that was already attempted', () => {
    const outbox = Object.fromEntries([entry('1', 'from', 'dev', 'attempted', 1), entry('2', 'to', 'dev', 'pending', 2), entry('3', 'to', 'other', 'pending', 2)]);
    const ops = reconcileOutbox(outbox, [{ from: 'from', to: 'to' }], identityWith('to'));
    expect(ops.find((o) => o.id === '2')).toMatchObject({ state: 'cancelled' });
    expect(ops.find((o) => o.id === '3')).toBeUndefined();
  });

  it('drops records of pruned identities', () => {
    const outbox = Object.fromEntries([entry('1', 'gone', 'dev', 'attempted', 1)]);
    expect(reconcileOutbox(outbox, [], identityWith('other'))).toEqual([{ id: '1', state: '', meta: '' }]);
  });
});
