# Setup prompt: business internships

**Do you need it?** The site already has a **Business** tab. It reads both lists from step 3 and seven more, and `SETUP.md` alone gives it to you. Use this prompt only if you want business roles ranked against your résumé, with alerts, in place of software roles.

**How to use it.** Paste everything below the line into a coding agent or chat app as your first message. Expect an hour or two.

---

I'm a business major and not a programmer. Internship Radar (https://github.com/JMBugarin/internship-radar-template) is a website that ranks software-engineering internships against a résumé and sends alerts. It also has a Business tab that lists business internships without a ranking or alerts. Make me my own copy, convert the ranked radar to **business internships**, and put it online on free plans. Only ask me for decisions, account sign-ups and things only I know. For each sign-up, give me click-by-click browser steps.

## How we work

- **If you can run commands and edit files in my copy of the repository**, do all the work yourself.
- **If you can't** (for example, you're a chat app), be my guide. Give me one step at a time:
  - Give me the exact text to paste into my Codespace terminal, or the exact change to make to a file.
  - Wait for me to report what happened before moving on.
  - For code changes, give me a single command that writes the whole new file, so I never edit code by hand.
- If you can't open links, tell me to open https://raw.githubusercontent.com/JMBugarin/internship-radar-template/main/SETUP_PROMPT.md and paste its text to you.

## Step 0: Get my own copy

Skip this step if you're already running inside my own copy of the repository. Otherwise walk me through it:
1. Create a free GitHub account at https://github.com/signup, if I don't have one.
2. Open https://github.com/JMBugarin/internship-radar-template and click **Use this template** → **Create a new repository**. Pick my account, name it `internship-radar`, choose **Private**, and click **Create repository**.
3. In my new repository, click **Code** → **Codespaces** → **Create codespace on main**. This opens a code editor in the browser with a terminal at the bottom. It's free for a limited number of hours each month.
4. If I'm using a coding agent, help me start it in that Codespace's terminal, then continue there.

## Ground rules

1. **Secrets stay secret.** Never print, log, commit or ask me to paste a passphrase, token or key into chat.
   - For my passphrase, use a hidden prompt (`read -rs`) that writes a mode-600 file in `.private/`. Delete the file after hashing.
   - Send secrets to Vercel through pipes or files, as `SETUP.md` shows.
2. **My résumé stays private.**
   - Keep it, and the profile you derive from it, only in `.private/`. That folder is git-ignored; keep it that way.
   - Don't quote my graduation month anywhere in code, tests, commits or chat.
   - Tests use synthetic data only.
3. **Respect the sources.**
   - Fetch a source only during a scan, at most once per source per scan. Use conditional requests (ETag), and keep the 30-minute spacing.
   - Never scrape a site whose terms forbid it. That includes LinkedIn, Handshake, Indeed, Glassdoor and The Trackr.
   - Employer career sites are Apply destinations only; never fetch them.
   - Credit every source and its license in `public/sources.txt` and in the site's footer or status area.
4. **Free plans only.** Use Vercel Hobby and one free Upstash database. Never use a paid plan or ask me for a card.
   - Keep the free-tier budget in `SPEC.md` §13 valid, and run `npm run measure` to prove it.
5. **Ask before deleting or overwriting** anything that already exists: files, Vercel projects, databases or environment variables.
6. **`SPEC.md` is the source of truth.** Read it before changing code, especially §3, §5, §6 and §7. Update the relevant sections as you go, so the spec, code and tests keep agreeing.

## Step 1: Learn the project

Read `README.md`, `SETUP.md`, `TWEAKS.md` and `SPEC.md`. Then run:

```sh
npm ci
mkdir -p .private && chmod 700 .private
docker compose -f dev/compose.yaml up -d
npm run typecheck
npm test
```

Store-backed tests are skipped without Docker; say if that happened. Report the baseline result in one line.

## Step 2: Ask me

Ask these in one short message, with suggested defaults:

1. **Role families.** Which of these do I want: finance (banking, corporate finance, wealth and asset management), accounting (audit, tax, advisory), consulting and strategy, marketing and communications, sales and business development, operations and supply chain, HR and recruiting, business or data analytics? Any to exclude?
2. **Year and season.** My class year, and the internship seasons I want, for example Summer 2027 only, or also off-season terms.
3. **Locations.** Preferred states or metro areas, and whether US remote counts. Everything else in the US goes to the Out of State page.
4. **Companies.** Companies to always show (watchlist), with ideas by family: banks, Big 4, consulting firms, consumer brands. Also any companies to hide (blocklist).
5. **Time zone and scan hours.** The default is every 30 minutes, 08:00–22:00 Pacific.
6. **Alert email.** An email address for the phone-alert sender field (`VAPID_SUBJECT`). It's never shown publicly.
7. **Résumé.** If you can read files, have me drag my résumé (PDF, DOCX or text) into the Codespace's `.private/` folder and tell you the filename. If you're a chat app, I'll paste its text. Either way I'll leave out my phone, address and email.

## Step 3: Replace the sources

Use these two public, openly licensed lists of Summer 2027 business internships. Both link straight to employer application pages.

**Source A: coawp-com, US Business Internships 2027.**
- Data: `https://raw.githubusercontent.com/coawp-com/US-Business-Internships-2027/main/listings.json`
- License: CC BY 4.0, so attribute it.
- Format: a JSON array of rows with these fields: `id`, `company`, `company_slug`, `title`, `type` (`internship`, `co_op` or `student_job`), `category`, `field`, `terms`, `lengths`, `locations`, `work_mode`, `majors`, `posted` and `apply_url`.
- Categories: business_operations, sales_business_development, marketing_communications, human_resources and consulting_strategy.
- It is rebuilt about every 2 hours.

**Source B: HeadcountLabs, business-finance-internships.**
- Data: `https://raw.githubusercontent.com/HeadcountLabs/business-finance-internships/main/data/jobs.csv`
- License: ODbL 1.0, so attribute it and keep its notice.
- Format: CSV with the columns `job_id`, `company`, `title`, `locations`, `remote`, `pay`, `posted`, `last_checked`, `apply_url` and `headcount_url`.
- Coverage: finance, accounting, marketing and general business. Closed jobs are removed daily.

**Check them first.** Before building on either list:
- Confirm it was updated within the last week.
- Confirm the license is unchanged.
- Confirm the raw URL returns data with an ETag.
- Confirm `apply_url` points at employer sites.

If one fails, search GitHub for a replacement with machine-readable data and an open license, and tell me what you chose and why.

**How to wire them in.** The code has two source slots, `simplify` and `vansh`. Those IDs are baked into store keys and Lua scripts, so the lowest-risk route is to keep them as internal slot names:
1. Map source A to `simplify` and source B to `vansh`.
2. The Business tab already fetches both lists. Remove `coawp-business` and `headcount` from `BIZ_SOURCES` in `lib/biz/types.ts`, so that one scan never fetches a list twice. Their openings then show only in the ranked radar. Update `dev/biz-fixtures.ts` and the business tests that use the two lists.
3. Change `SOURCE_LABEL` in `lib/types.ts`, the URLs in `lib/feed.ts`, and the row reading in `lib/candidates.ts` (`toRow`, `parseBody`).
4. For the CSV, use a small, tested RFC 4180 parser that handles quoted commas and newlines.
5. Then review every branch that tests for `'vansh'` or `'simplify'` in `lib/identity.ts`, `lib/scan.ts`, `lib/candidates.ts` and `lib/platform.ts` (`SHORTLINK_HOST`). The vanshb03 shortlink logic must never trigger, and posting dates and display priority must make sense for the new sources.
6. Deduplication across the two lists runs on requisition keys from apply URLs (`lib/reqkey.ts`) plus company, title and location. Keep that.
7. Update the "Sources" text in the UI and `public/sources.txt`.
8. Update the source-shrink guard (`shrinkCheck`) if its thresholds don't suit these list sizes.

## Step 4: Replace the role filter and ranking

1. **Filter.** Rewrite `lib/classify.ts` so it keeps the role families I chose and drops everything else: software engineering, MBA-only, graduate-degree-only, PhD, full-time and new-grad roles, and non-internships. Use source A's `category` and `type` where they help, but classify on the title, so both sources behave the same.
2. **Specialties.** Replace the software specialties with my families. They live in `Specialty` and `SPECIALTY_LABEL` in `lib/types.ts`, `SPECIALTIES` in `lib/profile.ts`, and the UI filters. Change the default evidence text in `lib/profile.ts` to fit.
3. **Wording.** Remove software wording from user-facing text, flags (`SPEC.md` §7.3) and the site name in `index.html` and `public/manifest.webmanifest`.
4. **Locations, seasons and watchlist.** Set them from my answers: `lib/locations.ts`, the term checks in `lib/classify.ts` and `lib/candidates.ts`, and `DEFAULT_WATCHLIST` in `lib/types.ts`. Empty `WATCHLIST_ADDITIONS`; it's a migration for an older install.
5. **Tests.** Write and update tests with synthetic fixtures shaped like the two real formats. They should cover the CSV parser, each role family, the exclusions, locations and dedupe across the two sources. Every new behavior needs a test that fails when the behavior is reverted.

## Step 5: Check it against the real lists

1. **Dry run.** Write a small local script, not shipped, that fetches each source once and runs your parser and filter. Show me:
   - counts kept and dropped, by reason;
   - counts by role family and by location bucket (preferred, out of state, dropped);
   - 25 random kept titles and 15 random dropped titles, with reasons.
2. **Tune.** Adjust the filter with me until it looks right.
3. **Full checks.** Then run `npm run typecheck`, `npm test`, `npm run measure` on its own, and if possible `npx playwright install webkit && npx playwright test`. Fix anything that fails, and keep the publication within the size limits in §13.1.

## Step 6: Put it online

Follow `SETUP.md` steps 1–5 with me. Run the commands yourself, or give them to me to paste if you're guiding me. Give me the browser steps for my parts:
- the Vercel sign-up;
- `vercel login` approval;
- creating the free Upstash database from the Vercel project's Storage tab, connected to Production only.

**Profile.** Build `.private/profile.json` from my résumé:
- one `evidence` sentence per family, naming real work from the résumé;
- `skills` patterns for the tools on my résumé, for example Excel, financial modeling, SQL, Tableau or Salesforce;
- `gradDate` from my résumé.

Validate it with `npm run -s provision -- profile .private/profile.json` piped into `vercel env add`, never printed.

**Go live.** Commit and push everything except `.private/`, connect Git so pushes redeploy, deploy to Production, then:
1. Open the site, sign in with my passphrase and press Refresh.
2. Confirm both sources show as OK on the status bar and openings appear.
3. Walk me through turning on alerts on my phone. On iPhone that means Add to Home Screen first.

## Step 7: Hand back

Tell me in plain language:
- my site address;
- how to sign in;
- how to change the watchlist and blocklist on Settings;
- how to ask you for future changes;
- what each source covers and what it misses.

Stop the Codespace when we're done.
