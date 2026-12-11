# Common changes

`SPEC.md` is the full design. The tests check the code against it, so when you change a behavior, update the matching SPEC section and its tests too.

## No code needed

| Change | Where |
| --- | --- |
| Companies to always show (watchlist) or never show (blocklist) | The site's **Settings** page |
| Alerts on or off | **Settings** → Alerts |
| Light or dark theme | **Settings** → Appearance |
| How strong a match must be to alert | `strongThreshold` in your profile, 0–100, default 60 (`SETUP.md` step 4) |
| Manual refreshes allowed per day | Vercel environment variable `RADAR_MANUAL_DAILY_CAP`, 0–48, default 8 |

## In the code

| Change | Files | SPEC |
| --- | --- | --- |
| Job sources | `lib/feed.ts` (addresses), `lib/candidates.ts` (reading each row), `lib/types.ts` (`SOURCES`, `SOURCE_LABEL`), `public/sources.txt` (credit and licenses) | §3 |
| Which roles count | `lib/classify.ts` | §5.1 |
| Role families used for ranking | `lib/types.ts` (`Specialty`, `SPECIALTY_LABEL`), `lib/profile.ts` (`SPECIALTIES`) | §7 |
| Seasons and year | `lib/classify.ts` (term checks), `lib/candidates.ts` (`parseTerms`) | §5 |
| Preferred locations, and what counts as Out of State | `lib/locations.ts` (`PREFERRED_STATES`, `CHICAGO_AREA`) | §5.2 |
| Starting watchlist for a new install | `lib/types.ts` (`DEFAULT_WATCHLIST`, `WATCHLIST_ADDITIONS`) | §2, §11.4 |
| How long a new opening stays (72 hours) | `lib/identity.ts` (`EXPIRY_MS`) | §6.5 |
| Scan times | `vercel.json` (`schedules`) and `lib/time.ts` (`SLOT_TIMES`, `TZ`). Change both together. | §8.1 |
| Flags shown on cards | `lib/profile.ts`, `lib/types.ts` | §7.3 |
| Site name and icon | `index.html`, `public/manifest.webmanifest`, `public/icon.svg` | |
| Look and layout | `src/styles.css`, `src/pages.tsx`, `src/components/` | §11 |

## Checking a change

In a Codespace or on your computer:

```sh
npm ci
docker compose -f dev/compose.yaml up -d   # local test database; tests that need it are skipped without it
npm run typecheck
npm test
npm run measure                            # free-tier usage check, run on its own
```

`npx playwright install webkit && npx playwright test` runs the browser tests.

## Shipping a change

Commit and push to your GitHub repository. Once `npx vercel git connect` has been run, Vercel redeploys automatically. Otherwise run `npx vercel deploy --prod`.
