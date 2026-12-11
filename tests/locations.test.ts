import { describe, expect, it } from 'vitest';
import { classifyLocation, classifyLocations, locationUnclear } from '../lib/locations.js';

const one = (t: string) => classifyLocation(t);

describe('location classification (SPEC 5.2)', () => {
  it.each([
    ['San Francisco, CA', 'CA', true, true],
    ['SF', 'CA', true, true],
    ['South SF', 'CA', true, true],
    ['LA', 'CA', true, true],
    ['NYC', 'NY', true, true],
    ['New York, NY', 'NY', true, true],
    ['Seattle, WA', 'WA', true, true],
    ['Austin, TX', 'TX', true, true],
    ['Kingwood, Houston, TX', 'TX', true, true],
    ['Long Island City, Queens, NY', 'NY', true, true],
    ['Hunt Valley, Cockeysville, MD', 'MD', true, false],
    ['Arlington County, Arlington, VA', 'VA', true, false],
    ['Chicago, IL', 'IL', true, true],
    ['Evanston, IL', 'IL', true, true],
    ['Springfield, IL', 'IL', true, false],
    ['Illinois', 'IL', true, false],
    ['California', 'CA', true, true],
    ['Washington', 'WA', true, true],
    ['Washington, D.C.', 'DC', true, false],
    ['Washington, DC', 'DC', true, false],
    ['Ontario, CA', 'CA', true, true],
    ['Boston, MA, USA', 'MA', true, false],
  ])('%s → %s us=%s preferred=%s', (text, state, us, preferred) => {
    const l = one(text);
    expect(l.state).toBe(state);
    expect(l.us).toBe(us);
    expect(l.preferred).toBe(preferred);
  });

  it.each([
    'Toronto, ON, Canada', 'Toronto, Canada', 'Ontario, Canada', 'Montréal', 'Canada',
    'London, United Kingdom', 'Dubai - United Arab Emirates', 'Kanata, Ottawa, ON, Canada', 'Remote in Canada',
    'Bengaluru, Karnataka, India',
  ])('%s is not US', (text) => {
    expect(one(text).us).toBe(false);
  });

  it.each(['Remote in USA', 'Remote (US)', 'Remote in US', 'Remote, United States', 'US Remote', 'Remote - United States'])(
    '%s is US remote and preferred',
    (text) => {
      const l = one(text);
      expect(l.us && l.remote && l.preferred).toBe(true);
      expect(l.remoteCountryUnknown).toBeFalsy();
    },
  );

  it('resolves a bare Remote with the rest of the record', () => {
    const us = classifyLocations(['Remote']);
    expect(us[0]!.us && us[0]!.remote && us[0]!.remoteCountryUnknown).toBe(true);
    const withUs = classifyLocations(['Remote', 'United States', 'Princeton, NJ']);
    expect(withUs[0]!.us).toBe(true);
    const canada = classifyLocations(['Remote', 'Canada']);
    expect(canada[0]).toMatchObject({ key: 'remote|canada', remote: true, us: false, preferred: false });
    expect(canada.some((l) => l.us)).toBe(false);
  });

  it.each([
    ['simplify:ce2e8cb1-4e6c-471b-8ea0-1c51c40c0453', ['SF'], ['san francisco|CA']],
    ['simplify:0b9bc238-c2f8-4a21-bab3-763ddfe3d051', ['Hunt Valley, Cockeysville, MD'], ['hunt valley|MD']],
    ['vansh:b0800f70-da67-4572-bcc6-f5075f78c237', ['Remote (US)'], ['remote|us']],
    ['vansh:500651ab-57e3-4721-b7ad-ff18b0cad169', ['Remote', 'Canada'], []],
    ['vansh:75ec7c2d-f2e6-46ce-a19d-5684917fbdae',
      ['San Francisco, CA', 'New York, NY', 'Toronto, Canada', 'Remote'], ['san francisco|CA', 'new york|NY']],
  ])('%s uses the resolved US keys for routing and matching', (_id, raw, keys) => {
    expect(classifyLocations(raw).filter((loc) => loc.us).map((loc) => loc.key)).toEqual(keys);
  });

  it('keeps bare remote ambiguous in mixed records and preserves explicit US remote', () => {
    const mixed = classifyLocations(['Remote', 'Louisville, KY', 'Toronto, ON']);
    expect(mixed[0]).toMatchObject({ key: 'remote|ambiguous', remote: true, us: false, preferred: false });
    expect(mixed.some((loc) => loc.preferred)).toBe(false);
    const explicit = classifyLocations(['Remote', 'Remote (US)', 'Canada']);
    expect(explicit.filter((loc) => loc.us)).toEqual([
      { text: 'Remote (US)', key: 'remote|us', remote: true, us: true, preferred: true },
    ]);
  });

  it('retains the no-country assumption when another part is unrecognized', () => {
    expect(classifyLocations(['Remote', 'To be determined'])[0]).toMatchObject({
      key: 'remote|us', us: true, preferred: true, remoteCountryUnknown: true,
    });
  });

  it('splits <br> joined locations', () => {
    const l = classifyLocations(['Remote</br>United States</br>Princeton, NJ']);
    expect(l.map((x) => x.text)).toEqual(['Remote', 'United States', 'Princeton, NJ']);
  });

  it('treats country-only US as unclear, not out of state', () => {
    const l = classifyLocations(['United States']);
    expect(l[0]!.us).toBe(true);
    expect(l[0]!.preferred).toBe(false);
    expect(locationUnclear(l)).toBe(true);
    expect(locationUnclear(classifyLocations(['United States', 'Denver, CO']))).toBe(false);
    expect(classifyLocation('Multiple Locations, United States').us).toBe(true);
  });

  it('uses one canonical key for aliases', () => {
    expect(one('NYC').key).toBe(one('New York, NY').key);
    expect(one('SF').key).toBe(one('San Francisco, CA').key);
  });
});
