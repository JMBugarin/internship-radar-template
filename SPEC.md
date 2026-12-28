# Internship Radar: specification

Revision 3 · 2026-12-09

## 1. Purpose

Internship Radar is a private, mobile-friendly website for one owner. It helps the owner
find relevant software internships early enough to apply the same day.

The radar reads two public internship lists and keeps only open US software roles that fit
the owner's profile. It shows fresh, strong matches first, each with a short reason grounded
in the owner's résumé, and the owner applies on the employer's site.

The résumé is private:
- No résumé text is committed to this repository.
- The radar uses a derived profile (section 7.1) held in a production environment variable.
- Local acceptance uses a synthetic profile.

## 2. Owner preferences and decisions

| Topic | Decision (2026-12-09) |
| --- | --- |
| Roles | Software engineering and developer internships. Specialties: ML engineering and ML infrastructure; infrastructure, cloud and SRE; backend and distributed systems; systems and performance; mobile; full-stack and web; general SWE. |
| Excluded roles | Data science, analytics and analyst roles; quant; hardware; product and program management; research and applied scientist roles. |
| Terms | Summer 2027 and off-season 2027 (Winter, Spring, Fall 2027), plus listings with no term. |
| Preferred locations | Texas, New York State, California, Washington State, the Chicago area, and US remote. |
| Watchlist | Google, Microsoft, Datadog, Databricks, Amazon, Apple, Meta, NVIDIA, Cloudflare, Snowflake, Stripe, Palantir. **Owner added on 2026-12-10:** Netflix, Uber, Airbnb, LinkedIn, Pinterest, Snap, Lyft, DoorDash, Spotify, Reddit; Salesforce, Adobe, Oracle, IBM, Intel, AMD, Qualcomm, Cisco, Intuit, Atlassian; TikTok, ByteDance, Tesla, SpaceX, Waymo; Jane Street, Citadel, Hudson River Trading, Two Sigma, Coinbase, Robinhood, Ramp, Plaid (quant roles stay excluded). Editable in settings, and the additions are merged once into saved settings (section 11.4). Matching roles anywhere in the US appear on Main. |
| Blocklist | Empty at launch. Editable in settings. A blocked company is hidden on every page and never alerts, even if it is on the watchlist. |
| Scan window | Daily half-hour slots through 21:30 Pacific, plus 21:45. Scheduled starts stay within 08:00–22:00 Pacific. Gaps of 15–45 minutes are accepted (section 8.1). |
| Expiry clock | An opening leaves 72 hours after the earlier of its source posting date and the time the radar first found it. Older postings found for the first time are not shown, except at watchlist companies. **Owner changed 2026-12-10:** every opening at a watchlist company stays while a source still lists it, whatever its age, with no count limit. Past its 72 hours it is marked "Still open" (section 6.8). Alerts still go only to new discoveries. |
| Expired-ID memory | While any source still lists the ID, plus 7 days. Only identity data is kept (section 6.6). |
| Ambiguous vanshb03 rows | Absorbed: a vanshb03 row that matches more than one Simplify opening is not shown on its own (section 6.3). |
| Alerts | Opt-in Web Push for strong openings newly discovered on Main. Bootstrap discoveries are silent. At most one alert per remembered opening. Each alert targets every device subscribed at reservation (section 10). |
| Unique shortlink match | **Owner confirmed 2026-12-09.** Join a single metadata match as an unverified alias. Divergent duplicates can show twice, and distinct openings can be represented by one card (section 6.3). |
| Analyst, scientist and ML titles | **Owner confirmed 2026-12-09.** Exclude named analyst and scientist roles even if the title also mentions software. Require evidence of software or ML engineering for the ML specialty (section 5.1). |
| Manual refresh volume | **Owner confirmed 2026-12-09.** At most 8 manual refreshes per Pacific day on top of the shared five-minute cooldown, to keep the free quotas safe. The cap is the configuration value `RADAR_MANUAL_DAILY_CAP` and is re-derived from the measured costs in V5 and V6 (section 13.2). |
| Hosting and fixture store | **Owner confirmed 2026-12-09.** Vercel Hobby and one free Upstash database for Production. Run isolated acceptance against local Redis. Preview has no store credentials (section 12). |

## 3. Sources and source rules

The 2026-12-09 feed copies contained the counts below. Earlier conditional requests that day
received a weak ETag on `200` and no body on `304`. Treat counts and validators as observations.

| Source | URL | License | Decoded bytes, total rows, active and visible |
| --- | --- | --- | --- |
| `simplify` | `https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json` | No license displayed | 13,491,368 bytes, 17,979 total, 5,078 active and visible |
| `vansh` | `https://raw.githubusercontent.com/vanshb03/Summer2027-Internships/dev/.github/scripts/listings.json` | MIT | 2,537,676 bytes, 4,928 total, 2,644 active and visible |

**Basis for use.** The vanshb03 repository carries MIT. Preserve its notice with the source
attribution. Simplify identifies the file as the structured source of its public job list.
The radar uses individual factual job details for the owner's private search in its own
selection and order. It retains the minimum factual fields in section 6.6 and keeps no source
code, descriptions, public feed mirror or downloadable copy. Public GitHub access does not
grant an off-platform license to reuse a protected compilation. If either publisher withdraws
its feed or objects to this use, disable that source immediately and stop serving its
contributions. Reads and Hide omit cards that use a disabled source, including for a retained
repost date (section 6.9), until a fenced rebuild can
restore cards supported by the remaining source. Suppress pending deliveries for affected
cards. Purge the withdrawn source's snapshots, match data and pending notifications under
the scan fence. An operator updates the enabled-source flags and their version atomically
in the store. Fetch, publication and delivery check that version before acting.
Resume only when the publisher makes an acceptable source available or grants permission.
[U.S. Copyright Office guidance on facts and titles](https://www.copyright.gov/circs/circ33.pdf) ·
[GitHub terms, section D](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#d-user-generated-content) ·
[Simplify source format](https://github.com/SimplifyJobs/Summer2027-Internships/blob/dev/CONTRIBUTING.md#listingsjson-schema) ·
[vanshb03 repository and license](https://github.com/vanshb03/Summer2027-Internships).

**Fetch rules.**
- Fetch only the two configured GitHub raw URLs, at most once per enabled source per scan.
  Reject redirects. Never follow a URL from a feed as part of a scan.
- Each fetch sends a descriptive `User-Agent` with no personal data, and a conditional
  `If-None-Match` only when a stored snapshot exists for that exact ETag (section 6.6).
- Reject a response that exceeds 40 MiB decoded or takes more than 60 seconds. Enforce the
  decoded limit while streaming, before JSON parsing. Fetch enabled sources concurrently.
- On a `403` or `429`, the source is marked unavailable. It is not fetched again until the
  later of `Retry-After` and 15 minutes; it is not retried within the same scan.
- No GitHub token is used.

**Requests the radar never makes.**
- It never requests an employer site. Employer URLs are only used as Apply link destinations.
- It never requests `go.vansh.nyc`. Every vanshb03 `url` is a shortlink on that host, and the
  host's `robots.txt` (`User-agent: * / Disallow: /`, reported on 2026-12-09) bars
  automated access.
- The browser never requests them automatically either: there is no prefetch, no favicons and
  no link previews (section 12).

**Record fields.**
- Common: `id` (UUID string), `company_name`, `title`, `url`, `locations[]`, `active`,
  `is_visible`, `date_posted` and `date_updated` (epoch seconds), `sponsorship`.
- Simplify adds `terms[]`, `category` and `degrees[]`. vanshb03 adds `season`.

**Feed validation.**

- A core row needs a UUID `id`, string `company_name`, `title` and `url`, an array of
  string `locations`, and Boolean `active` and `is_visible`. Drop and count malformed rows.
  Every row whose `id` is shared with another row in the same body counts as malformed, so
  a single upstream duplicate never takes the source down. An invalid Apply URL can still yield a row
  with no Apply link.
- Parse `date_posted` and `date_updated` independently. Accept positive integers in epoch
  seconds that convert to valid millisecond dates. Treat missing or malformed values as
  absent. Store the converted values as milliseconds.
- Simplify `terms` and `degrees` must be arrays of strings. Treat a missing, mixed-type or
  empty array as unknown. Trim and drop blank entries. Parse known terms with `lib/terms.ts`
  and treat unrecognized values as unknown. For degrees, retain only a recognized degree
  label from this feed (Bachelor's, Master's, PhD, MBA, Associate's, JD, MD, PharmD, DO,
  Incomplete, Certificate or Bootcamp). With no recognized labels, mark degrees unknown.
  vanshb03 `season` must be a string. Otherwise treat it as unknown. Blank or malformed
  Simplify `category` and unrecognized `sponsorship` convey no evidence. Known sponsorship
  values are the two restrictions in section 7.3 and `Offers Sponsorship`.
- Accept a JSON array with at least 95% well-formed rows and a passing shrink check. Keep the
  preceding snapshot and ETag on rejection.
- Compare the active and visible count to the last accepted body. Below half that count,
  require three successive schema-valid low-count bodies within 10% of the first low count,
  spanning at least 60 minutes. Restart the sequence on a different low count. A normal
  accepted body clears it. Failures and `304` add no observations. Bootstrap requires at
  least 50 active and visible rows.

## 4. Pipeline

A scan runs under the scan lease (section 8). It has a hard deadline of 200 s from lease
acquisition.

1. **Fetch** each source that is not in backoff, independently (section 3).
2. **Filter** each accepted body into candidates (section 5). A `304` reuses the stored
   snapshot. A failed source uses its last accepted snapshot.
3. **Group** candidates into openings (section 6).
4. **Advance** the state: identity, expiry and tombstones (section 6).
5. **Commit** the snapshots and ETags, scan state, published list, source and run status,
   request outcomes and alert reservations in one fenced write (section 8.4).
6. **Dispatch** committed alert deliveries (section 10).

Fit, explanations, the watchlist and the blocklist are applied when listings are read
(section 7), so a settings change applies at once and is never stale in the stored state.

## 5. Candidate filter

A source record becomes a candidate when it is well formed and every rule below holds.

1. **Open.** `active` and `is_visible` are both true.
2. **Term.** Terms are normalized to `(season, year?)`. Simplify `terms` such as
   `"Summer 2027"` and `"Winter 2027"` give a season and a year. vanshb03 `season` values
   (`"Summer"`, `"Fall"`, `"Spring/Summer"`) give seasons with year 2027, since that repository
   covers the 2027 cycle. `"N/A"` and `"null"` mean unknown. A record passes when its term set
   is empty, contains a term with unknown year, or contains a 2027 term.
3. **Title year.** A record is excluded only when its title names a term with another year,
   such as `Summer 2026`, `Fall 2028` or `2026 Summer`. Eligibility wording such as
   `Class of 2028` or `2028 graduates` does not exclude a record.
4. **United States.** At least one of its locations is in the US, using record-level remote
   resolution (section 5.2).
5. **Role.** The title and the Simplify category classify as an included specialty
   (section 5.1).
6. **Degree.** The record is excluded when Simplify `degrees` is known and lacks a
   Bachelor's option. Titles naming a graduate degree are excluded by section 5.1.

### 5.1 Role classification

The classifier works on the raw title: lower-case, accent-folded and padded with spaces, with
punctuation kept. It never uses the normalized title from section 6.1, so words such as
`intern` and `c++` stay visible.

**Signals.**
- **Strong software:** `software engineer|developer|development|engineering`,
  `sw engineer|developer`, `swe`, `sde`, `developer`, `programmer`.
- **Engineering words:** `engineer`, `engineering`, `developer`, `development`, `software`,
  `programmer`, `devops`, `automation`.

**Simplify category rules.**
- `Quant`, `Quantitative Finance`, `Product` and `Product Management` are always excluded.
- `Hardware` counts only when the title contains `software` or `sw engineer|developer`. This
  admits, for example, Firefly Aerospace's "Software Engineering Intern".
- `Software` and `Software Engineering` turn a title with no specialty match into general SWE
  when it contains `engineer` or `engineering`.

**Exclusions.** These are checked in order. Each has a lift condition: a title that matches the
lift is not excluded by that rule.

| Code | Pattern (summary) | Lifted by |
| --- | --- | --- |
| quant | `quant(s)`, `quantitative`, `trader`, `trading intern/analyst/assistant`, `strat(s)` | never |
| degree | `PhD`, `Ph.D`, `master(s)`, `MBA`, `doctoral`, `postdoc` | never |
| management | `product manag…`, `program manag…`, `project manag…`, `product owner`, `scrum`, `product strategy/operations/marketing` | never |
| support | `help desk`, `IT support`, `desktop support`, `technician`, `service desk` | never |
| business | `marketing`, `sales`, `financ…`, `accounting`, `audit…`, `human resources`, `HR`, `recruit…`, `legal`, `supply chain`, `procurement` | engineering words |
| data | `data scien…`, `data analy…`, `analytics`, `business intelligence`, `BI` | strong software, or `data engineer…` |
| analyst | `analyst`, including plural | never |
| research | `scientist`, including plural | never |
| research | `research…`, `scholar` as subject terms | strong software |
| safety | `safety engineer`, `safety engineering` | strong software |
| hardware | `hardware`, `electrical`, `FPGA`, `ASIC`, `RTL`, `analog`, `PCB`, `silicon`, `mechanical`, `manufacturing`, `RF`, `RFIC`, `IC design`, `design verification`, `design for test`, `optical`, `circuit…`, `photonic…` | strong software |
| firmware | `firmware` | `software` |
| design | `UX`, `UI/UX`, `user experience`, `graphic design`, `product design`, `interaction design`, `visual design` | strong software, `front-end`, `full stack` |

In phrases such as `tools for scientists` and `analyst tools`, the named profession is
the audience for the software. Classify the role using the other title evidence.

**Specialties.** These are checked in priority order, and the first match wins. A rule matches
on its inherent patterns. It also matches on its contextual patterns when the title has
engineering words. ML also requires strong software wording, `software`, `MLOps`, a
named ML engineering role, data, platform or autonomy engineering, or SRE or DevOps with
AI infrastructure. A subject like `agentic` or `Gen AI` alone conveys no engineering role.

| Specialty | Inherent | Contextual |
| --- | --- | --- |
| ml | `machine learning`, `ML`, `MLOps`, `LLM(s)`, `deep learning`, `computer vision`, `NLP`, `GenAI`, `neural`, `A.I.` | `AI`, `artificial intelligence`, `inference`, `generative`, `agentic` |
| infra | `devops`, `site reliability`, `SRE`, `kubernetes`, `production/release/build engineer`, `system(s) development engineer` | `infrastructure`, `infra`, `cloud`, `platform(s) engineer`, `platform engineering`, `reliability`, `networking`, `network automation/software/infrastructure`, `observability` |
| backend | `backend`/`back-end`, `distributed system(s)`, `data engineer…`, `microservice…` | `server(s)`, `API(s)`, `database(s)`, `storage`, `data infrastructure`, `data platform`, `distributed` |
| systems | `system(s) software`, `operating system(s)`, `embedded software`, `compiler(s)`, `kernel`, `low latency`, `CUDA`, `C++`, `Rust`, `game engine`, `simulation software` | `performance`, `GPU(s)`, `graphics`, `embedded` |
| mobile | `iOS`, `Android`, `Flutter`, `React Native`, `mobile app/application/developer/development/engineer/engineering/software` | `mobile` |
| fullstack | `full stack`, `front-end`, `web developer/development/engineer/engineering/application`, `UI engineer`, `JavaScript`, `TypeScript`, `React` | `web` |
| general | `software`, `sw engineer…`, `SWE`, `SDE`, `developer`, `programmer`, `application(s) development`, `app development`, `member of technical staff`, `QA`, `automation engineer`, `test automation`, `SDET` | none |

The tables live in `lib/classify.ts` as data. They are tested against
`tests/fixtures/title-vectors.json`: 336 real titles from both feeds, sampled by outcome on
2026-12-09 and reviewed by hand. A vector that is a known accepted
mislabel says so in the file.

### 5.2 Location classification

The location field is split on `;`, `|` and `<br>`. Each part is classified as follows.

- **Remote.** A part containing `remote` is remote.
  - The rest of the part names the country or state. `Remote in USA`, `Remote (US)` and
    `Remote, United States` are US remote. `Remote in Canada` is non-US remote.
  - Resolve bare `Remote` once for the whole record with `classifyLocations`. US evidence
    includes recognized US cities, states, country-only and explicit US remote. Foreign
    evidence includes recognized countries, Canadian provinces and explicitly foreign remote.
  - Foreign evidence alone makes bare remote non-US with the foreign region's key when one
    region is known. With multiple foreign regions, use `remote|foreign`.
  - Both US and foreign evidence make bare remote `remote|ambiguous`. Keep the explicit US
    locations eligible. Bare remote does not satisfy the US remote filter or pair as US remote.
  - US evidence alone or no recognized country evidence makes bare remote eligible as
    `remote|us` with the `remote-country` flag. Explicit US remote remains eligible in every
    case and carries no inferred-country flag.
- **City and state.**
  - Parts are split on commas and ` - `. A trailing `USA` or `United States` is dropped.
  - When the last part is a US state code, `DC`, or a full state name, the part is in that
    state. Earlier parts are the locality. Nested forms such as
    `Hunt Valley, Cockeysville, MD` and `Arlington County, Arlington, VA` work this way.
  - A non-US country or a Canadian province (`ON`, `BC`, `QC`, `AB` and so on) in any later part
    makes the location non-US. `Ontario, CA` is California; `Ontario, Canada` is Canada.
- **Aliases.** `NYC`, `New York City`, `SF`, `South SF`, `San Francisco`, `SF Bay Area`,
  `Bay Area`, `Silicon Valley`, `LA`, `Los Angeles`, `Seattle`, `Chicago`, `Austin`, `Dallas`,
  `Houston`, `Boston` and `Washington, D.C.` map to their state. A bare state name maps to that
  state, with no locality.
- **Country only.** `United States`, `USA`, `US` and `Multiple Locations, United States` are US
  with an unknown state.
- **Anything else** is unknown and treated as non-US.

**Preferred locations.**
- TX, NY, CA and WA.
- US remote.
- IL when the locality is in the Chicago-area list: Chicago, Evanston, Oak Brook, Oakbrook
  Terrace, Schaumburg, Naperville, Deerfield, Northbrook, Skokie, Rosemont, Downers Grove,
  Lombard, Itasca, Lake Forest, Riverwoods, Lincolnshire, Hoffman Estates, Elk Grove Village,
  Arlington Heights, Des Plaines, Oak Park, Northfield, Bannockburn, Glenview, Wheeling,
  Vernon Hills, Bolingbrook and Westchester. A bare `Illinois` is not preferred.

**Unknown US state.** A US location with an unknown state is never treated as out of state.
An opening whose only US locations have unknown states goes on Main with the flag
`location-unclear`, since it may be in a preferred state. The state filter offers "State not
listed" for these.

Use the resolved US locations for eligibility, routing, display filters and alias matching.
Their keys are `locality|state`, `remote|us` or `|us`. Keep ambiguous remote display text on a
mixed card without treating it as a US option.

## 6. Identity, deduplication, expiry and retention

### 6.1 Normalization

- **Company:** fold accents and lower-case. Remove anything in parentheses. Turn punctuation
  into spaces. Drop trailing `inc`, `llc`, `ltd`, `corp`, `corporation`, `co`, `company`,
  `technologies`, `group` and `holdings`.
- **Title (for matching only):** fold accents and lower-case. Turn punctuation into spaces,
  keeping `+` and `#`. Drop the tokens `intern`, `interns`, `internship(s)`, `summer`, `fall`,
  `spring`, `winter`, `2027`, `co`, `op` and `coop`.
- **Match title:** the normalized title without the token `project`, with its words sorted.
  Sources reorder, punctuate and qualify the same posting differently, for example
  "Machine Learning Engineer Project Intern - Global Monetization Product and Technology"
  and "Machine Learning Engineer Intern, Global Monetization Product and Technology". Derive
  it when comparing and never store it, so stored match rows need no rewrite.
- **Fallback URL:** serialize the parsed, trimmed URL with `normUrl`. Browser URL syntax
  canonicalizes scheme, hostname, default port and empty root path. Keep query names, values
  and order, including repeated names. Preserve fragments and non-root trailing slashes.
  Only a provider-specific requisition key may ignore destination components. Use fallback
  URL grouping only for a valid Apply URL (section 6.7).

### 6.2 Requisition keys

A requisition key is extracted from a Simplify URL with provider-specific rules. Each key is
prefixed with the provider, and with the host where IDs are per tenant.

| Provider | Rule |
| --- | --- |
| Workday (`myworkdayjobs.com`, `myworkdaysite.com` and subdomains) | Last segment's suffix after its final underscore, at least three alphanumeric or hyphen characters including a digit. Uppercase and scope by host. |
| Greenhouse | Numeric `gh_jid` on a direct link, numeric `token` on a Greenhouse host, or a number after `/jobs/` on `greenhouse.io` or its subdomains. |
| Lever | UUID after the company segment on `jobs.lever.co` or `jobs.eu.lever.co`. |
| Ashby | UUID after the company segment on `jobs.ashbyhq.com`. |
| iCIMS | Number after `/jobs/` on `icims.com` or its subdomains, scoped by host. |
| Oracle Cloud | Alphanumeric or hyphen ID containing a digit after `/job/` on `oraclecloud.com` or its subdomains, scoped by host. |
| SmartRecruiters | First path segment starting with six or more digits on `smartrecruiters.com` or its subdomains. Use the leading digits. |
| Amazon | Number after `/jobs/` on `amazon.jobs` or `www.amazon.jobs`. |
| Meta | Number after `/jobs/` or from `id` when the segment is absent on `metacareers.com` or its subdomains. |
| Google | First six or more digits from the segment after `/results/` on a careers path on `google.com`, `www.google.com` or `careers.google.com`. |
| Microsoft | Number after `/job/` on `careers.microsoft.com` or its subdomains. |
| Tesla | Number after `/job/` on `tesla.com` or `www.tesla.com`. |
| Apple | First six or more digits after `/details/` on `jobs.apple.com`. |
| Eightfold | Number after `/job/` or in `pid` when the segment is absent on `eightfold.ai` or its subdomains, scoped by host. |
| UKG | `opportunityId` UUID on `ultipro.com` or its subdomains. |
| Rippling | UUID after `/jobs/` on `ats.rippling.com`. |
| Workable | Uppercase the alphanumeric ID of at least six characters after `/j/` on `apply.workable.com`. |
| Jobvite | Alphanumeric ID of at least six characters after `/job/` on `jobs.jobvite.com`. |
| Goldman Sachs | Number after `/roles/` on `higher.gs.com`. |
| SuccessFactors | Last path segment of at least six digits when `ats=successfactors`, scoped by host. |
| TikTok and ByteDance | Number after `/search/` or `/position/` on `lifeattiktok.com`, `joinbytedance.com` and their subdomains, or `jobs.bytedance.com`. |

`lib/reqkey.ts` defines precedence, exact host and ID tests, and key strings. Use it only on
validated Simplify Apply URLs. vanshb03 shortlinks carry no requisition evidence.

### 6.3 Grouping

1. Group listed Simplify rows by `req:<key>` when keyed, `url:<normalized URL>` when keyless
   with a valid link, and `member:<source:id>` otherwise. Distinct verified keys stay
   separate. Record the evidence as `requisition`, `exact-url` or `member`. Exact URLs
   identify an Apply destination and can be shared by postings. Keyless rows with the
   same metadata and different destinations stay separate.
2. Compare each listed vanshb03 row against distinct Simplify groups, including compact
   expired rows and still-retained expired match rows from section 6.6. A group matches
   when at least one direct member meets every comparison in the following table. Count a
   group once even if several rows match it. Resolve a retained expired match row through
   its current key or merged ID before counting it. Count retained matches with no listed
   group by their retained direct ID. Use the same comparisons for live and expired rows.

   | Field | Comparison |
   | --- | --- |
   | Company and title | Normalized companies and match titles (section 6.1) equal, with neither value empty. |
   | Locations | The resolved US keys intersect, or either row has US country-only as its sole US key. |
   | Seasons | A shared season, or either row has no known season. |
   | Posting | The two source-reported postings are within seven days, or either is absent. |

3. For one hit, store `{kind: "metadata", member, targetGroupId}`. For multiple hits, store
   `{kind: "absorbed", member}` and omit the card. For zero hits, store
   `{kind: "standalone", member}` and group by its source ID. A metadata alias of a
   suppressed direct group is suppressed too. Never resolve a shortlink. Two standalone
   shortlinks with identical metadata remain separate.
4. An unverified single match can hide a distinct same-title requisition listed only on
   vanshb03 behind the Simplify card, including after that card expires. Two titles that
   differ only by `project` or word order count as the same title. A true duplicate with
   other title differences or a nonmatching location can show twice. An edited city and
   state-only pair has different keys. Opaque destinations make both errors unavoidable.
   Keep the metadata match separate from member home identity and the verified key index,
   so the policy can change without rewriting stored identities.

### 6.4 Durable opening identity

Use opaque server-generated opening IDs (`oid`). Persist these records.

| Record | Fields and authority |
| --- | --- |
| Member | `{source, member, homeOid, firstSeenAt, ageRef, absentSince?, expiredAt?, placement}`. A Simplify member's home follows its direct group. Each shortlink has a home that survives while it is a metadata alias or absorbed. Its placement records the effective `oid` for a standalone or alias, or records absorption. An alias placement also keeps its target direct identity. |
| Identity | `{oid, kind, firstSeenAt, ageRef, alertId?, expiredAt?, reposts?}`. The kind is direct or shortlink. A current direct identity may be represented temporarily by a shortlink. Repost evidence is keyed by supporting member (section 6.9). |
| Verified key index | `reqKey → oid`, with source-attributed backing member observations. Keep historical keys from verified merges while their backing history is retained. Preserve original owners until the assignment below settles any competing claims. |
| Hidden action | `{actionId, oid, createdAt}`, indexed by action and by effective identity. An opening is hidden while one or more of its actions are active. |

For each scan, build all groups before assigning any IDs. Use retained member records and
key observations, including withdrawn and expired records.

1. Direct groups claim IDs by exact verified key and by prior homes of their direct
   members. A matching verified key can carry an ID even when all publisher IDs change.
   An equal fallback URL groups current rows but creates no historical key claim.
   A shortlink in a direct group makes no ID claim. An absorbed shortlink retains its home
   history and receives no published ID.
2. Standalone shortlinks claim their own home. They also claim their last effective direct
   ID if that ID was represented by this same shortlink as an alias or continuation and
   no direct group claims it in this scan. Preserve the continuation placement when the
   direct listing disappears. Absorption clears this continuation. If several aliases
   could continue the same direct ID, only one can take it.
3. Sort claims across all groups by evidence in this order: exact verified key, direct
   member, direct continuation, shortlink home. Within each rank use earlier prior
   `firstSeenAt`, more overlapping direct members, lexicographically smallest current
   member, then smaller `oid`. Walk the order once and assign only when both group and ID
   are free. Allocate a new ID for every remaining group. A new direct ID inherits the
   earliest discovery and age evidence of its own direct members and their direct claims.
   A shortlink that splits while the direct ID stays assigned uses its own home and its
   own dates, hide and alert state.
4. After assignment, merge a losing direct ID into a keyed winner only when the losing ID
   claims that group through its verified key or a prior home of a direct member now
   carrying that key, and is unassigned with no claim on another direct group. Common
   current requisition evidence authorizes the merge. An ID with a conflicting claim
   stays separate in history. Merge retained dates, repost evidence and expiry by earliest value, repoint
   the merged home and key references, remap hide actions by action ID, and reconcile
   alert reservations and attempted deliveries (section 10). Never merge on shortlink
   metadata or URL equality alone. On an unverified regrouping, keep the old home and
   the group it belonged to. A return to that group gives the prior home precedence
   over regular direct member claims. An exact verified key still takes precedence.
   The prior home keeps its hide and alert state whether the borrowed group's other
   members remain listed or withdraw. A hide on direct A stays on A if an alias
   moves to direct B.
5. Publish at most one row per assigned ID. Persist placements and member history even for
   suppressed groups. Update each observed key to the assigned owner of its direct group.
   Retain unobserved keys with their original owner, following verified merge remaps.
   A returning known member, a surrogate or split of an existing
   group, a previously absorbed row, a verified merge, and a verified reissue never
   qualify by themselves as a new discovery. Section 10 specifies the mixed-source rule.

A scan commits the identity changes and any hide remaps with the current hide and alert
state under section 8.4. Hide actions created during a scan survive a retry after a version
conflict. Undo names the action rather than a former card ID (section 11.3).

### 6.5 Expiry and return

For each member, set `firstSeenAt` when it first enters an accepted candidate set. Set its
age reference to the earliest accepted value of `min(firstSeenAt, date_posted ?? date_updated
?? firstSeenAt)`. Re-dating never moves it forward. Keep the fallback age separate from
the source posting field. A direct identity accumulates the earliest age of its direct
members and merged identities. A weak alias cannot advance or backdate that identity's
clock. A standalone shortlink uses its home age. A direct continuation uses the direct
identity's existing age and the continuing member must itself be eligible.

- An opening is current when at least one listed eligible member supports it and store time
  is strictly below `expiresAt = ageRef + 72 h`. An identity first observed past the
  boundary starts expired. Mark expiry against that boundary. A withdrawn identity keeps
  its original clock and can reappear before the boundary with its original state. If the
  clock elapsed while it was withdrawn, a reappearance within retention is expired.
- A retained expired member stays out even if re-dated. A retained verified key keeps
  a new ID for that requisition out. If an expired direct member changes to a distinct
  explicit key, keep its tombstone on that source ID and do not apply it to the newly
  named key or its other members. Reject that member from the new group's state claims.
  A suppressed group need not publish an ID to retain its identity.
- For a shortlink, a unique metadata match to an expired direct group also stays out
  while that match persists. Keep its own independent age and home. If the match breaks,
  reassess it using that home and date, without treating it as a new discovery. A shortlink
  with its own expired home stays out regardless of a subsequent metadata match. It
  contributes neither display data nor expiry evidence to a fresh direct group. Keep
  same-metadata keyless rows separate unless their actual Apply destinations group them
  under section 6.3. Store no blanket company/title/location tombstone.
- Get `serverNow` and `expiresAt` with each listing response. All server reads omit expired
  cards, including Hidden, and calculate counts over the remaining set. The open client
  sets a timer for its earliest displayed expiry using server time and elapsed time.
  Recheck before calculating counts, on every status response even with equal versions,
  and when a tab becomes visible or resumes. Recheck the New filter at its 24-hour
  boundary using the same clock.
- Bootstrap is per source and means its first accepted `200`. Build compact expiry
  records for old candidates and publish fresh ones. The first ever scan with both
  sources unavailable publishes status with an empty list. See section 10 for alerts.

### 6.6 Snapshots and retention

Each source snapshot contains a schema version, ETag or null, accepted-body time,
active-visible baseline, the parse revision that produced it, its listed candidate rows
and a digest of the serialized payload. The parse revision changes when parsing derives
a field from the body that earlier snapshots lack. Revision 3 adds the closed row’s
location keys and year-aware terms to a detected repost (section 6.9). A compact row is
`[member, groupId, companyKey, titleKey, usLocationKeys, seasons, sourcePostedAt, ageInput]`,
where `groupId` is null for shortlinks and the section 6.3 group ID otherwise. Use null for
unknown dates and set `ageInput` from `date_posted ?? date_updated`. Sort and deduplicate keys
and seasons. Store fallback URL group IDs as SHA-256 digests of the normalized URL. Compare
direct URLs before digesting them on intake. Keep the match tuple captured at expiry until
its observation is pruned, so a publisher re-date does not erase earlier pairing evidence.
The compact row contains all the input needed to group or match after compaction. Store no
display fields for expired members. For a listed member below its own and its effective
opening's expiry boundaries, keep its display payload in the snapshot, even if absorbed.
Also keep it for every listed member, aliases included, of an opening watched at scan time (section 6.8).
That payload contains the original validated display fields of section 6.7 and metadata
needed for section 7. A shortlink suppressed by an expired direct match keeps a fresh
display payload only while its own 72-hour clock allows it to stand alone. Strip display
fields on the first fenced commit after the applicable boundary, even during an outage.
Compaction leaves evidence on the opening identity intact (section 6.9).
If a retargeted row needs display fields already compacted, it stays unpublished until the
next accepted `200` supplies them. Omit the conditional validator when such a listed
row needs rehydration.

Send a conditional GET only when the snapshot parses, matches its digest and schema, was
produced by the current parse revision, and the validator belongs to it. A snapshot from
another revision, including one with no recorded revision, stays the fallback on failure
and keeps its revision until a `200` body is fully parsed. Age-based compaction preserves the validator and updates the
digest. An unexpected `304` without a usable conditional request is a source failure. On
the next scan send an unconditional GET. A source that has never succeeded yields no
rows on failure. If an initialized snapshot is lost and its unconditional GET fails,
preserve the last publication and record the failure until that source returns a usable
body. Never infer removal from missing storage.

Retention applies per publisher observation, including every member behind the verified
key index and the normalized match row for each expired direct member. Keep observations
while listed in the latest accepted snapshot. On the first accepted body that omits an
observation, set `absentSince` to the scan time. A usable `304` proves the same presence
or absence as its snapshot. A subsequent presence clears `absentSince`. Prune at
`absentSince + 7 days` only when that source is usable and still confirms absence. Keep
withdrawn identities and shortlink homes by the same rule. A merged identity's key, hide
actions and alert ledger remain as long as a retained member or key observation references
them. Remove unreferenced identity state, unneeded withdrawn match fields and completed
outbox work. Never store the raw feed.

### 6.7 Displayed fields

Show the company, title, locations, specialty, platform, source posting date when present,
first discovery time, Apply link, source chips, fit, explanation and flags. A repost also
shows a "Reposted" chip and its first posting date (section 6.9). Combine current
displayable locations, flags and term evidence in stable, sorted order. Choose the display
and Apply member by this priority. Prefer Simplify with a valid direct link, then vanshb03
with a valid shortlink, then other displayable members. Within a priority use the smallest
source member ID. Take the company and title from the display member and use the earliest
valid `date_posted` among the displayable Simplify rows for a direct group. Where a
shortlink represents the card alone, use its source-reported posting date.
`date_updated` never supplies the displayed posting field.

Accept absolute HTTP or HTTPS links with a host and no embedded credentials. vanshb03
links must use HTTPS on `go.vansh.nyc` with the default port and one path segment. Render
"No valid link" when there is no valid Apply URL. Recognize application platforms only
from known host or provider URL rules. Keep ATS labels for Workday, Greenhouse, Lever,
Ashby, iCIMS, Oracle or Taleo, SmartRecruiters, SuccessFactors, Jobvite, UKG, Eightfold,
Workable, BambooHR, ADP, Dayforce, Paylocity, Rippling, Recruitee, Teamtailor, Avature and
Phenom. A valid direct link on an unrecognized host shows "Company site". Shortlinks and
cards with no valid Apply URL show "Unknown".

### 6.8 Held watchlist openings

An opening is watched when one of its deciding members has a company on the watchlist in
force at scan time. The deciding members are the direct members of a direct group, or the
shortlink itself for a standalone or continuing shortlink. A held opening is a watched
opening past its 72-hour boundary, or first observed past it, with at least one member
still listed in this scan. Held openings are an extra output of section 6.5. They change
no identity, expiry or tombstone state, so removing the company from the watchlist
restores the ordinary rule.

- **Which rows.** A listed direct group whose identity is expired, if it is watched. Its
  card combines its direct members and all listed aliases. A standalone or continuing
  shortlink whose own clock or opening has expired, if it is watched. A shortlink absorbed
  by several groups, a metadata alias of an unlisted expired direct opening, and a member
  held out of a new group stay out.
- **Evidence.** Every published card identifies the normalized companies of its deciding
  members, including companies outside the scan-time watchlist. The display company is
  implicit when it provides all the evidence. Otherwise `watch` contains the complete
  sorted set. The card retains its section 6.5 boundary. A continuing shortlink reaches
  that boundary on the earliest of its own, home and assigned identity clocks.
- **No limit.** Every held opening is published. Held cards count toward the publication,
  proposal and next-read limits of section 13.1 like any card. A proposal that does not fit
  follows the capacity recovery there. On the 2026-12-10 feeds with the default watchlist,
  412 of 506 cards were held, the publication was 71 KB and both bodies were accepted.
  With every company watched, 977 of 1,046 cards were held and the publication was
  185 KB. The vanshb03 body then did not fit and stayed on its previous snapshot.
- **Display fields.** A watched group keeps every listed member's display payload. If an
  alias has already been compacted, request its full body at the next fetch, even while
  the direct opening is fresh. At the boundary, publish from the available displays
  once every direct member has its display. Keep the direct Apply target and opening ID
  while waiting for an alias. Restore its source and combined fields when its body arrives.
- **Publication.** The worker publishes every eligible held card alongside the current
  cards and includes it in the Hide lookup. Held cards contribute neither discoveries
  nor `newCount`. The commit fences the settings version used to select the held cards.
- **Reads.** A listed card stays current through its boundary when any deciding company
  matches the current watchlist. This applies immediately when a company is added
  between scans. Listings, client `keep`, Hide and delivery use this evidence. Blocking
  the display company takes precedence. Routing, the watchlist chip and fit also
  recognize a watched display company.
- **Alerts.** Only an eligible fresh discovery can reserve an alert. At claim, apply the
  current watchlist and the reservation deadline as described in sections 10.2–10.3.

### 6.9 Reposts

**Owner decision 2026-12-11.** A role that a company closed and listed again under a new
requisition is a repost. Show it, marked "Reposted" with the first posting date, but never
as New and never with an alert.

- **Evidence.** Each source body keeps closed rows (`active: false`). When a body is parsed,
  an accepted row is a repost when a closed, visible, well-formed row of the same body
  meets every condition below. The repost date is the earliest qualifying closed posting.

  | Field | Condition |
  | --- | --- |
  | Company and title | Normalized company and match title (section 6.1) equal. |
  | Locations | The resolved US keys intersect, or either is US country-only. The closed row needs a US location. |
  | Terms | A shared season in the same year, a term without a year matching any year, or either side without terms. A later cycle's posting is a new opening. |
  | Posting | Both rows state `date_posted`. The closed row was posted at least 24 hours and at most 180 days before the accepted row. |

- **Scope.** An open twin is a concurrent posting. A same-requisition reissue keeps its
  identity (section 6.4) and can also carry the mark. The closed row's `date_updated`
  does not record when it closed. A company that reuses a generic title in the same place
  within 180 days can therefore have a distinct requisition marked as a repost and lose
  its alert.
- **Storage.** A marked row's display holds the current body's earliest matching date,
  closed US keys and parsed terms. For each shown member with evidence, keep the earliest
  date on the opening identity under that member ID, with the normalized company, match
  title and closed keys and terms. Prefer current details on a date tie. When upgrading
  a date-only snapshot, use the prior live row's keys and terms as the available evidence
  on its prior opening. Snapshots without dates need a successful full parse to find them.
- **Lifetime.** Keep evidence through unchanged scans, withdrawal, expiry, display
  compaction and watchlist rehydration. On a verified merge keep the earliest evidence
  per member. A split, reassignment or weak match does not transfer retained evidence
  to another opening. A current body can independently supply evidence there.
  Remove a member's evidence on source purge, pruning of that member or its opening
  (section 6.6), or when a full row for the member no longer meets the company, title,
  location, term or posting conditions above. A missing posting date also clears it.
  A compatible spelling change preserves it. A new match can replace invalid evidence.
- **Publication.** If the supporting member no longer contributes display fields, use
  its evidence only while a shown member of the same opening still matches the stored
  company, title, locations and terms. Apply the posting gap to the supporting member.
  Publish the earliest qualifying date strictly before the card posting date (section 6.7)
  as `repostOf`. Ignore equal or later dates. An undated card takes the earliest qualifying
  date. Track a date from a source no longer shown for source policy and Hide without
  adding a source chip or changing the Apply link.
- **Effects.** A card with `repostOf` is never a discovery, never reserves an alert
  (section 10.2), cancels any pending delivery reserved before the mark arrived, including
  one moved to it by a verified merge (section 10.3), is never New in the API, the scoring tier or the browser filter (sections
  7.2 and 11.2), and is left out of `newCount`. Its 72-hour clock, routing, Hide and held
  status are unchanged.

## 7. Profile, fit, explanations and flags

### 7.1 Profile

`RADAR_PROFILE` is a base64 JSON object of at most 16 KB, set only for Production. Local tests use a synthetic profile. It has these fields:
- `gradDate`: the expected graduation month as `YYYY-MM`.
- `strongThreshold`: an integer from 0 to 100. The default is 60.
- `specialties`: for each of the seven specialties, `{weight: 0–60, evidence}`. `evidence` is
  one sentence written from the résumé; it names a project and the concrete work.
- `skills`: up to 40 entries of `{label, pattern, bonus: 0–10, evidence}`. Each `pattern` is
  matched against the raw title text.

**Validation.**
- A missing specialty gets weight 40 and the generic evidence "This matches your software
  projects".
- An invalid profile does not stop scans, because the profile is only read when listings are
  read and when alerts are chosen. Listings then show without fit or explanations, with a
  "Profile unavailable" banner, and alerts are skipped.

The profile is server-only. The API returns only the rendered explanation for each opening.

### 7.2 Fit and order

`fit = weight(specialty) + min(25, sum of matching skill bonuses) + (watchlist ? 10 : 0)`,
capped at 100.

**Strong.** An opening is strong when `fit ≥ strongThreshold`.

**Fresh.** An opening is fresh when it was found 24 hours ago or less and is not a repost (section 6.9).

Lists are sorted in four tiers:
1. strong and fresh;
2. strong and not fresh;
3. fresh and not strong;
4. the rest.

Within a tier, newer `firstSeenAt` comes first, then higher fit, then the `oid`.

**Explanation.** The explanation has one or two sentences:
1. `<Specialty label> role: <specialty evidence>.`
2. When skills matched, at most two of them: `Title mentions <labels>: <evidence>.`

The watchlist shows as a chip, not as text. Explanations use only profile text and the listing
title. Job descriptions are never fetched.

### 7.3 Flags

Flags are shown for the owner to check, and none of them hides an opening.

| Flag | When | Text |
| --- | --- | --- |
| `grad-window` | always, because neither source states one | Graduation window not listed. Check that graduates in your expected month qualify. |
| `degree-unknown` | no Simplify member lists degrees | Degree requirement not listed. |
| `graduate-wording` | the title contains `graduate` | Title mentions graduates: check it is open to undergraduates. |
| `citizenship` | `sponsorship` is `U.S. Citizenship is Required` | Requires U.S. citizenship. |
| `no-sponsorship` | `sponsorship` is `Does Not Offer Sponsorship` | No visa sponsorship. |
| `remote-country` | a bare `Remote` resolved to the US | Remote country not stated. |
| `location-unclear` | only unknown-state US locations | Location not listed. |
| `off-season` | at least one known season and no known Summer season | Off-season term, such as Fall 2027. |

## 8. Scans

### 8.1 Scheduled slots and actual start times

Two static Vercel Schedules use `America/Los_Angeles` and target the private function
`api/scheduled-scan`. Use `0,30 8-21 * * *` and `45 21 * * *`. There are 29 slots
per day, or 899 in 31 days. Hobby dispatch jitter is 15 minutes. The function target
has no provider retry guarantee. [Schedules timing](https://vercel.com/docs/schedules/concepts#jitter) ·
[Limits](https://vercel.com/docs/schedules/limits#hobby-limits) ·
[Function targets](https://vercel.com/docs/schedules/handle-runs#function-targets).

Key a slot by its schedule ID and provider `scheduledAt`. Accept delivery metadata from
the private schedule handler. Compute UTC bounds with the named timezone, including
daylight saving time. A scheduled lease starts at or after the nominal slot and before
both slot plus 15 minutes and 22:00 Pacific. Require at least 15 minutes since the day's
last actual scheduled start. With half-hour windows this spacing check matters at the
21:45 slot. Ordinary consecutive admissions are 15–45 minutes apart. Store time makes
each check at lease acquisition, including a retry after waiting. Manual starts outside
the schedule remain available.

First try coverage under section 8.3. If a scan is too early or the lease is busy, keep the
slot pending. A delivery can wait once, up to the next known admission time or lease
release. The wait ends at least 10 seconds before the worker's 60-second admission
phase does, so the retry call still reaches the store in time. Cap the wait at the slot
close. If the slot still cannot
start, leave its pending record for a running commit, duplicate, manual start, or later
scheduled handler to settle. At close it becomes `missed` with the last reason
(`spacing`, `contention`, `worker-lost` or `budget`). A delivery at or after close is
`late` and cannot acquire a lease for that slot. Keep any prior slot result. From the
date the schedule is enabled, reconcile closed nominal slots within the 48-hour ledger.
If no delivery or usable coverage exists, record `missed` with reason `no-delivery`.
Status materializes overdue outcomes when polled, and the next worker persists them
independently of the browser. The UI shows the next window and any missed slot. A delayed
or absent delivery, outage, or contention can create gaps over 45 minutes. The free
scheduler cannot guarantee a successful scan in every slot.

### 8.2 Manual refresh

`POST /api/refresh` requires a session and same-origin JSON. The `enqueueRefresh` script
reads store time and performs these checks and writes atomically.

1. An existing five-minute cooldown returns `429 cooldown` with `retryAt`.
2. An unresolved request returns `409 refresh-pending` with its ID. Reconcile timeouts
   before this check. Keep earlier requests independently addressable.
3. After `RADAR_MANUAL_DAILY_CAP` (default 8) accepted requests that Pacific day, return
   `429 daily-limit` with the
   next Pacific midnight. During a quota pause, return `429 scan-budget` with the reset
   time. Rejections consume neither a request nor a cooldown.
4. Increment that day's counter and create
   `{id, requestedAt, expiresAt, state: "queued", attempts: 0}`. Set `expiresAt` to ten
   minutes after enqueue. Set the global cooldown to five minutes after enqueue.
   Return `202` with the ID and `cooldownEndsAt`.

Use `waitUntil` to kick that request. The UI tracks its ID, even when another device sends
a later request. An admitted request has an explicit terminal result. When the daily cap
is reached, show "Daily refresh limit reached" and the Pacific reset time after the
cooldown clears. On heavy-use days this is a stricter limit than the five-minute cooldown
alone. Scheduled scans still run.

### 8.3 Admission, worker loss and coverage

Store request and slot state as `queued`, `running` or terminal. A running item stores
`runId` and attempt number. Terminal items store reason, time and, where applicable,
`runId`, source outcomes and published version. Keep terminal requests, slots, execution IDs
and small run receipts for 48 hours. A trusted clock in the store supplies admission,
expiry and deadline comparisons. In Production use Redis `TIME` inside each script.

The coordination record carries `storeFormat = 3`. Admission and refresh can
initialize a fresh store or upgrade one that has format 2 or unmarked coverage
history (`coverageSince`). On upgrade they rebuild the manual index from all
starts minus the retained scheduled run IDs, keeping original timestamps. Starts
whose scheduled evidence expired count as manual until their 31-day expiry.
The index and marker change in one script. Unmarked pre-release run, schedule or
ledger history without coverage and unknown markers require an operator reset.
Layout-dependent routes return `503 store-format` on incompatible history.
Recovery and writes check the format before changing that history.

The `admit` script performs the following sequence.

1. Read the coordination record and store time. For a delivery, look up `executionId`
   and bind a new one to the slot. A terminal execution or slot returns its existing
   result. A duplicate for a running slot returns that state. Persist a new slot before
   any sleep. Multiple executions of the same slot share its outcome.
2. Invalidate a lease after its 240-second lifetime. Mark its unfinished run
   `abandoned`. Requeue its still-running request only if it still names that run, has
   time left and has attempts remaining. An expired or exhausted request becomes
   `failed` with `request-expired` or `attempt-limit`. A still-running slot attached to
   the abandoned run becomes `missed` with reason `worker-lost`. Persist the
   abandonment and recovery together.
3. For each pending slot, use a committed usable run as coverage only if that run
   actually started in the slot's allowed admission window, including the spacing
   check against the most recent earlier scheduled start, and every enabled source
   returned an accepted `200` or usable `304`. Require
   at least one usable source. Store `covered` and the covering run ID. Keep recent
   spacing-qualified starts through the slot ledger window. Status and reconciliation
   use those starts even after a later failure. A partial, failed or abandoned run never coalesces another delivery.
4. If a lease is active, report contention. Otherwise evaluate the admission window,
   spacing and budget. Of the 1,400 rolling starts, manual starts, including recovery
   attempts, may use 472. The other 928 cover 32 days of 29 nominal slots, each with
   at most one actual scheduled start, so manual retries can never take a scheduled
   start's place. A manual start beyond its share fails the request with `budget`. A scheduled worker may take a pending slot only within its own
   allowed window. A manual worker can start for a queued manual request at any time
   and its result can cover a pending slot only under the rule above. A scheduled
   start also claims the queued manual request, if present. The lease and claim write
   is atomic and increments the attempts of the exact records claimed.
5. Set `lease = {token, runId, trigger, startedAt, deadlineAt, until, requestId?, slotId?}`
   with a random token, the claimed attempt numbers, a 200-second commit deadline and a 240-second expiry. Record the
   actual scheduled start immediately. Return the claim to exactly one worker.

A manual worker can retry admission once within its 60-second admission phase, under the
same 10-second reserve. Every later schedule delivery
runs reconciliation, even on a late or duplicate execution. It can recover manual work
when it admits a scan. An authenticated status poll can kick a queued or expired-running
request after 20 seconds without progress and no active lease. Store a reservation for
that kick under `admit` so concurrent polls cannot start extra workers. Reclaim attempts
are counted only on lease acquisition. Cap manual requests at three attempts and
scheduled slots at one actual scheduled start. Allow at most two bounded waits per slot,
with one waiting worker at a time. If no callback
arrives by a deadline, the request or slot is terminal by its stored deadline on the next
read or worker reconciliation. Recovery needs a new invocation. An open browser is
optional.

### 8.4 Fenced commit and publication

Allow at most 60 seconds before acquiring the lease, 200 seconds under the lease, and
20 seconds after it for dispatch. This leaves 20 seconds for setup and response within
the Hobby 300-second maximum. Pass an absolute deadline to each phase. Each fetch gets
at most 60 seconds and ends by the local work deadline. Allow up to two seconds to
reserve recovery work within its phase budget. A write that reaches Redis at or after
the stored deadline loses the fence. When a lease, terminal write or reservation
result is unknown, stop waiting and let the store reconcile it.
[Vercel duration limits](https://vercel.com/docs/functions/limitations#max-duration) ·
[`waitUntil` lifetime](https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package#waituntil).

The worker reads the snapshots, identity state, published digest, current settings, hide
actions, subscriptions and outstanding alerts. Prepare the next records and alert
reservations in Node. The `commitScan` script reads `TIME` and checks the exact lease
token, run ID, deadline and the attempt numbers for records it will complete. It
compares source policy, settings, hide, subscriber and outbox versions against the
worker's inputs.
On a version mismatch, refresh those inputs and rebuild the proposal once within the
same lease. If that fails again, record `state-conflict` through `finishFailure` or let
the lease expire. Before its first write, each script validates argument counts and
every key type its writes require. Build and validate the entire commit write plan.
Write blobs with `MSET` and apply hash and index updates in the same script. Split
large argument lists into batches of at most 512 fields or field and value arguments
so no write can exceed Lua's argument limit.

A successful commit writes the snapshots with their validators, compact identity state,
published rows, hide and alert changes, updated source status and a run receipt. It
settles the exact claimed records and releases the lease in the same write. A claimed
request ends `done` for all enabled sources usable, `partial` for some, or `failed` for
none. A claimed slot records the corresponding outcome and whether it was usable
coverage. Close any other eligible covered slots in that write. `finishFailure` checks
the same fence and writes only terminal status, attempted source outcomes and lease
release. It leaves the previous publication and validators intact. A late or replaced
worker cannot mutate them, finish a newer attempt or dispatch uncommitted alerts.

A run receipt contains `runId`, trigger, actual start and finish, source outcomes
(`ok`, `not-modified`, `failed:<code>`, `backoff` or `disabled`), outcome, `changed`,
version and linked request or slot IDs. Advance publication `version` on each scan
commit. Compare canonical published projections, sorted by `oid`, to compute `changed`.
Include membership, source chips, company, title, display and canonical locations,
specialty, platform, Apply destination, source posting and discovery times, expiry,
and the flags and metadata used for eligibility and display. Ignore object key order,
source array order, validators and run times. Update `listingsUpdatedAt` only when that
projection changes. A material edit with the same IDs advances it. Settings and hides
have independent versions and are applied at read time. Visibility can also change at
the expiry deadline between commits. The last-scan time comes from the run receipt.

`GET /api/status` returns the three versions, `listingsUpdatedAt`, `lastRun`, lease status,
the active request and optionally a requested retained ID's result, cooldown and
budget reset times, next schedule window and latest slot outcome, source availability,
last success and attempt, counts, retry times and `profileOk`. Share the poll between
visible tabs on one device. Poll at 120 seconds while visible and 20 seconds for up to
ten minutes while a request is active. The Refresh response requests an immediate poll
through the same owner. Apply a reply only while its session and tracked request
selection are current. Pause when hidden. On return to visibility, poll status and
recheck expiry. Refetch listings only when a status version is newer than the loaded
one. A refused read waits for its reset time before the client retries it.

## 9. Source failure and last valid results

Network errors, timeouts, rejected responses, invalid conditional responses and backoff
mark the source unavailable. Preserve its last usable snapshot and the source's
retention state. A healthy source may publish changes while its peer is unavailable.
During dual failure, a fenced commit records status and performs expiry and compaction
against intact snapshots. Until the store recovers from a write failure, keep the last
published results and apply expiry to reads and to the open tab. A missing initialized
snapshot follows the recovery rule in section 6.6. A disabled source follows section 3.

Show the unavailable source, when it failed and whether its last good results are
visible.

## 10. Alerts

### 10.1 Device subscription

Alerts are opt-in. On iPhone, use iOS 16.4 or later, add the site to the Home Screen and
subscribe from a direct tap. Settings explains how to restore permission after a
denial. Store a subscription under the SHA-256 of its validated endpoint, with a
unique registration ID. Cap subscriptions at 20. A device can replace or remove its
own registration. [WebKit Web Push requirements](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

Parse the endpoint as an absolute HTTPS URL. Require port 443, whether implicit or
explicit, and an empty username and password. Reject fragments. Allow host
`fcm.googleapis.com`, `updates.push.services.mozilla.com`, and strict subdomains of
`push.apple.com`, `push.services.mozilla.com` and `notify.windows.com`. Match complete
DNS labels. Apply the same validation on subscription and send. Use a transport that
returns redirects as failures and never follows them. On `404` or `410`, remove the
subscription only if its registration ID is unchanged.

### 10.2 Reservation

Reserve one alert per new strong Main opening. Use the same routing, score and blocklist
rules as the listing API. Held openings (section 6.8) and reposts (section 6.9) are never new. A previously known authoritative direct identity, verified
reissue, previously shown or absorbed standalone member, split or continuation is
ineligible. A new group needs at least one member first discovered in this run from
a source that had bootstrapped before the run and returned an accepted body now.
Bootstrap-only discoveries are silent. A group with a new member from an already
established source can qualify even if the other source is bootstrapping. An old
member from an established source is insufficient.

For a newly found direct group, a unique match to a previously standalone shortlink
that reserved an alert suppresses a second alert for this discovery. Treat it as the
same possible opening for this decision. A shortlink formerly attached to a different
direct listing supplies no inherited alert state. A false metadata match can suppress
a distinct opening.

Reserve during `commitScan`. Compare current settings, hides, subscriptions and outbox
versions as in section 8.4. At reservation the proposed opening must be unexpired,
visible on Main, strong with a valid profile, unblocked, unhidden and unreserved.
Choose the eligible set again after a version conflict. With no subscribers, there
is no reservation and no alert backlog for later subscribers.

Write the opening's `alertId`, its immutable reservation time and its pending delivery
records atomically with the new identity and publication. Each delivery stores
`{alertId, oid, endpointHash, registrationId, state, sendBy}`. Capture subscribers at
reservation. Set `sendBy` to 24 hours after reservation. This lets a subsequent watchlist
addition keep an existing delivery eligible through the ordinary opening boundary.
Retain an identity's reservation marker for the identity's entire retention window.
Verified merges preserve all attempted devices and the earliest reservation. If both
identities have pending deliveries for a device, keep at most the earlier one, and
cancel all its pending deliveries if either has already attempted. Two alerts already
sent before evidence of a merge cannot be recalled. A metadata regroup never moves
a reservation to a different direct identity.

### 10.3 Delivery and recovery

The fenced publication commit cancels every pending delivery for a marked current or
held opening, using the surviving opening ID after merge reconciliation. It removes
the notification payload, preserves attempted history and writes the remaining pending
count in the same commit. This covers the full queue even when dispatch cannot run.
Losing the mark later never revives a cancelled delivery.

The commit worker, subsequent scan handlers and authenticated status recovery can
drain pending work. A scan that records an admitted failure can drain deliveries
from the prior publication. Every dispatch first reserves a turn in the store
while there is no live scan lease. Read the current publication and view in Node to decide eligibility.
The `claimDelivery` script compares those versions and the source-policy version. It
checks its own clock against the effective deadline. For a kept card this is the stored
`sendBy`. For any other card it is the earlier of `sendBy` and the current publication
boundary. At equality the delivery has expired. The script verifies the registration
and pending reservation in the outbox. On a match, mark the delivery attempted before its
single network request. Cancel pending work if a hide, block, source disable or removal
took effect after reservation, if the current card is marked a repost (section 6.9), or if
the opening is no longer current under the current watchlist (section 6.8). Use a short request timeout and bounded concurrency
within the dispatch budget. A dispatch considers at most 20 pending deliveries.
Dispatch starts and delivery checks have daily server allowances in section 13.2.
A timeout, redirect or worker death after claim
can lose that notification. Never retry an attempted send. A crash before claim leaves
the work pending for the next invocation, including when no browser is open.

Send one notification per opening per captured device, with the company, title and
location and a tap destination on the radar. The owner accepted that this text appears
on the lock screen. The payload contains no profile text. The at-most-once rule applies
to remembered identities and device registrations. A new opaque ID with divergent
metadata can be indistinguishable from a distinct opening, and identity evidence can
also arrive after both openings alert.

## 11. Website

The site is a single-page app (Vite, Preact and TypeScript) served as static files, plus Vercel
Functions under `api/`. It is mobile-first: usable at 360 px wide with no horizontal scroll. It
has a web app manifest and a service worker that handles only push and notification clicks. The
service worker has no fetch handler, so it never caches responses.

### 11.1 Pages

None of the pages below shows a blocked or expired opening. A held watchlist opening
(section 6.8) counts as current and carries a "Still open" chip. Each item has its
72-hour boundary as `expiresAt`, and `keep: true` when a deciding company is on the current
watchlist. An open page shows a `keep` item past its boundary as "Still open" and drops
any other item there, without another reply.

- **Main (`/`):** current openings that are not hidden, located in a preferred area, with a
  `location-unclear` flag, or from a watchlist company in any US location.
- **Out of State (`/out-of-state`):** all other current openings that are not hidden. Main
  links to it and shows its count.
- **Hidden (`/hidden`):** hidden current openings, each with Unhide.
- **Settings (`/settings`):**
  - watchlist and blocklist;
  - this device's alerts;
  - theme;
  - Sign out, and Sign out everywhere.

### 11.2 Filters

Filters on Main and Out of State:
- **Role:** specialty, multi-select.
- **State:** includes "State not listed".
- **Remote only:** at least one resolved US remote location.
- **New:** found within 24 hours, and not a repost (section 6.9).
- **Recent only:** leaves out held watchlist openings, those past their 72-hour boundary
  (section 6.8). URL parameter `recent=1`.
- **Platform.**
- **Keyword:** case-insensitive, over company, title and locations.

Filters run in the browser over the loaded list and are kept in the URL query.

### 11.3 Hide and undo

- **Hide.** `POST /api/hide {oid}` validates the current card (section 6.8). The hide script
  creates a server-issued action ID and increments `hiddenVersion` in the same write.
  Hiding an already hidden current card returns its existing action. Return the action
  ID, the version and `created`, which is false for an existing action. If the card is stale, return `409` and refetch. Allow up to 1,000
  stored hide actions. At capacity, return `409 hide-limit` for a new action.
  Undo and Unhide remain available. Validate against a compact lookup of each published
  card's boundary, sources, normalized display company and deciding companies. Each
  changed publication replaces the ID-prefix buckets in one batched write. Nonempty
  indexes include the normalized watchlist and blocklist in fields `w` and `b`.
  Every settings write updates both mirrors atomically. Redis rejects a blocked display
  company and matches each watchlist entry to a deciding company by exact name
  or whole-word prefix. It returns the boundary, sources, keep bit
  and versioned status. Company names stay inside the store. Hide checks source
  usability and fences publication, source policy, settings and the effective expiry
  at the write. The next scan rebuilds an older index even for an unchanged publication.
  Until then, an older entry requires a known empty blocklist. On upgrade, if settings
  were saved and index 2 lacks field `b`, every Hide returns `409`, even for an
  unblocked opening. The first successful scan rebuilds index 3 with display companies
  and restores Hide for unblocked openings. The device ignores placement from a reply older than its loaded snapshot.
  It applies a current confirmation to the returned opening, including a surviving
  opening after a merge, and keeps the server's sort order in every list. It applies the returned `hiddenVersion` without
  refetching listings only when its own write made the change and the version is exactly
  one past its loaded version. Otherwise it refetches, and a refused refetch leaves the
  confirmed placement in place. A refused hide, Undo or Unhide restores the card's previous place and names
  the reason, including the reset time of a read limit.
- **Page loads.** The card moves before the reply comes. Hide, Undo and Unhide are sent with
  `keepalive`, so a page load or a closed tab does not cancel them. Each body is under
  100 bytes, and browsers allow 64 KB of such bodies at one time.
- **Undo.** The 10-second toast calls `POST /api/unhide {actionId}`. The script removes
  exactly that action from its current attachment and increments `hiddenVersion` when
  it changes state. A repeat is harmless. The reply names the opening and whether
  another action still hides it, so the device restores the card to Main only when it
  is no longer hidden. A verified merge can move the action before
  Undo. Actions created separately on the same surviving card stay in force.
- **Unhide from Hidden.** `POST /api/unhide {oid}` removes all current hide actions on that
  card in one script and replies with the opening and `hidden: false`. An action created
  after an earlier Undo has its own ID.
- **Sync.** Other devices see the new `hiddenVersion` on their next poll and refetch.

### 11.4 Settings writes

`PUT /api/settings {version, watchlist, blocklist}` is a compare-and-set on `settingsVersion`.
On a version mismatch it returns `409` with the current settings. Entries are trimmed. There
are at most 100 names of up to 80 characters each. The stored settings string can
use up to 24 KB in the Redis REST response. An oversized settings write returns `413`.

Each write stores the defaults revision `settingsDefaults = 2` in the view hash with the
lists. Saved settings without it predate the 2026-12-10 additions. They gain each added
name that is not already listed (by normalized company) or matched by the blocklist, up to
100 names. Lists that would exceed the settings size limit are kept as they were. The
first settings read stores the merged lists with the revision under the next
`settingsVersion`. A save against settings without the revision is refused. The server
performs the same upgrade and returns `409` with the merged lists. A form loaded before
the upgrade therefore conflicts instead of dropping the additions, and a name removed
later stays removed. Listings and scans merge in memory until the upgrade. Settings never
saved return the full default watchlist at form version 1. A first PUT from a version-0
form gets `409` with those defaults. The first successful save writes version 2 and
preserves intentional removals. Scan commits, Hide writes and delivery claims use the stored version, which stays at 0
until that write.

### 11.5 Theme

- Light mode is the default.
- The toggle stores `radar-theme` in `localStorage`, and an inline `<head>` script, allowed by
  its CSP hash, applies it before first paint.
- The choice is remembered per device.

### 11.6 Status bar

The status bar shows:
- "Listings updated <time>" for the last material publication, and "Last scan <time>
  (<outcome>)" including successful no-change scans;
- the request state, such as "Refresh queued…", "Scanning…", "Refresh done: 3 new" or
  "Refresh failed";
- the next-scan window;
- a banner for each unavailable source;
- the Refresh button with the shared cooldown countdown, and the daily or scan budget
  reset time when applicable.

Times are shown in Pacific time.

## 12. Access, privacy and security

**Session required.** Every `/api/*` route needs a session, except `POST /api/login` and the
private scheduled function. The static shell and assets contain no personal data.

**Login.**
- `POST /api/login {passphrase}` needs a same-origin JSON request.
- Before any hashing, one atomic script counts the attempt per client IP (from Vercel's
  `x-real-ip`) and globally. At most 5 attempts per IP per 15 minutes and 30 per hour in total
  are allowed; beyond that the response is `429`. A refused attempt does not count.
- Each counter is a hash with one field per attempt. Its window starts with the first field and
  ends when the key expires.
- The passphrase is verified with scrypt (`N=2^15, r=8, p=1, maxmem=64 MiB`, 16-byte salt,
  32-byte key). The stored format is `scrypt$15$8$1$<salt b64url>$<key b64url>`. Verification
  uses `timingSafeEqual`.
- A good owner sign-in clears the IP counter. A good guest sign-in removes its own field from
  both counters and changes no other attempt. If the window has ended, that field is gone, so
  a late removal does not change the next window.

**Sessions.**
- Each session is a random 32-byte token. The cookie is `__Host-radar_session`, with
  `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=15552000` (180 days).
- Redis stores `session:<sha256>` with the same TTL. The hash `sessions` maps each session to
  its expiry. Expired entries are pruned at each login, and at most 20 sessions are kept, with
  the oldest evicted.
- Sign out deletes this session. Sign out everywhere deletes every session.

**Write requests.**
- Each needs `Content-Type: application/json`, and an `Origin` header equal to the site origin.
  Otherwise the response is `403`.
- This applies to login and local fixture mutations too.

**Caching.**
- Every API response has `Cache-Control: no-store, private` and `Vary: Cookie`.
- The service worker never caches.
- On sign-out, or on any `401`, the client discards all in-memory listing data and returns to
  sign-in.
- Theme is the only `localStorage` entry.

**Headers.**
- A CSP that allows only:
  - `default-src 'self'`;
  - `script-src 'self'` plus the theme script hash;
  - `style-src 'self'`;
  - `img-src 'self' data:`;
  - `connect-src 'self'`;
  - `frame-ancestors 'none'`;
  - `base-uri 'none'`;
  - `form-action 'self'`.
- `Referrer-Policy: no-referrer` and `X-Content-Type-Options: nosniff`.
- `X-Robots-Tag: noindex, nofollow`.

**Apply links.** They have `rel="noopener noreferrer"` and `referrerpolicy="no-referrer"`. Feed
strings are rendered as text, never HTML.

**Environments.**

- **Production:** use one Upstash Free database. Scope its credentials, real profile,
  passphrase hash and VAPID keys to Production. Use a single region for scan and store
  traffic. [Upstash free database entitlement](https://upstash.com/pricing/redis#how-many-databases-can-i-create).
- **Preview:** give deployments no storage credentials, scheduled scan targets, profile
  or authentication and push secrets. Preview serves the static shell. Private APIs
  return unavailable, and fixture endpoints return `404`.
- **Local acceptance:** run the app and the same handlers against a dedicated Redis
  container started with a fresh volume and a loopback-only Upstash REST adapter. Use
  the same Redis commands and Lua scripts, synthetic profile and session data, a
  local feed service, a controlled clock and a fake push transport. The adapter forwards
  commands including `EVAL` to Redis and returns Upstash REST result or error shapes.
  Run without the Production environment and allow network access only to the local
  test services. The fixture process exits if store or connector URLs point outside
  that local environment.
- Fixture mutations require an authenticated local session and same-origin JSON. Register
  fixture endpoints only in the local test runner. Reject `RADAR_TEST_MODE` at build
  time in Production, and fail closed on both deployed environments at runtime. All
  `/api/test/*` requests there return `404` before authentication. Local controls can
  set the clock passed by the fixture adapter to the scripts and terminate a worker.
  Production uses Redis time and has no clock or worker override.

**Secrets.**
- Secrets are only in Vercel environment variables. Each value is entered by the owner in a
  private prompt, or generated locally, and piped to `vercel env add` without echoing.
- They never appear in source or chat, and never in logs.
- Logs never contain session tokens, the profile, passphrases, push endpoints or subscription
  keys.

## 13. Storage and free-tier budget

Production uses one Upstash database. Local acceptance uses the same key and script
contract. Redis scripts use declared keys and bounded records. Scripts call only the core
`redis.call` API with string and hash values and parse no JSON in Lua, because the local
Redis offers Lua libraries that Upstash does not document. Node encodes and decodes JSON
and compressed values. A script that needs a library is allowed only after a probe on the
Production database confirms it at first deploy. Large values use
gzip plus base64. Read status and published listings without the source snapshots.

| Key | Content |
| --- | --- |
| `snap:simplify`, `snap:vansh` | Gzip plus base64 snapshots from section 6.6. Each pairs the ETag and the exact usable payload. |
| `identity` | Compressed source-attributed member history, retained match rows and key observations, identities and reservation markers. |
| `published` | Compressed material card projection and its digest, indexed by `oid`. Include routing metadata and each expiry timestamp. |
| `status` | Publication and read versions, listing update time, most recent run and slot summary, source policy version and enabled flags, source status and shrink tracker, active request and lease summaries. |
| `coordination` | Store format marker, lease, request and slot ledger, recent run and execution receipts, cooldown, daily counters and the rolling admission budget: all starts in `coord:starts` and manual starts in `coord:manual-starts`. Bound by the retention and rate limits in section 8. |
| `view` | Current settings, hide actions and their versions. |
| `push:subs`, `push:outbox` | Subscriptions, pending or attempted deliveries and their versions. Keep attempted delivery evidence needed to reconcile retained verified identities. Remove finished payloads and keep only registration IDs and outcome markers. |
| `session:<sha256>`, `sessions`, `attempts:ip:<ip>`, `attempts:all` | Session tokens by hash, index and throttling. TTLs follow section 12. |
| `guest-session:<sha256>`, `guest-sessions` | Guest session tokens and their index (section 16.5). |
| `biz:meta`, `biz:rows`, `biz:board`, `allow:business` | Business board source state and generations, packed source rows, the published board and the read allowance (section 16). |

### 13.1 Size limits and recovery

Bound the serialized REST commit body at 2 MB, inclusive of script, keys and arguments.
Limit a production proposal to 1 MB and the next complete scan read to 1.2 MB.
Include the three REST pipeline envelopes, repeated fields across hashes, and the
encoded size of the proposed values. Reserve space for settings, hide actions,
subscriptions and status that can grow between scans. Limit each stored subscription
to 2,048 encoded bytes and the published result to 300 KB. Apply the same bounds to
the complete reread and second proposal after a version conflict. A bootstrap sizing probe on the dated
copies measured 178,320 bytes of snapshots, 306,336 bytes of identity data and 17,956
bytes for a publication with one card per fresh candidate before grouping. This estimate
excludes the small store envelope, existing user state and accumulated absence history.
V5 and V6 measure the actual encoded requests and reads.

On a size rejection, remove expired display fields and completed payloads and prune
only observations eligible under section 6.6, then size the result again. Try both
fresh source proposals together first. If that exceeds a limit, try each fresh source
against the previously committed snapshot of the other. Prefer the proposal that
accepts the greater number of source bodies, then Simplify in a tie. Treat each
nonfitting body as `capacity` unavailable. Do not change its validator, baseline, or
absence evidence. Retry on a future scan with an unconditional GET for that source.
If even the old snapshot pair cannot produce a valid proposal, `finishFailure`
records `capacity` and keeps the publication and snapshots. Keep enforcing read-time
expiry. Recovery accepts a later fitting source body and compacts confirmed absences.
A growing feed or very long outage can exceed the finite store limit. While it lasts,
keep the last usable publication and expiry guarantees and report the source capacity
failure. Never evict protected identity history to fit fresh listings.

### 13.2 Usage

The Redis free tier allows 500,000 commands and 10 GB of bandwidth per month.
It also provides 250 MB of storage and a 10 MB request limit.
[Redis limits and pricing](https://upstash.com/pricing/redis).

**Normal estimate.** The example uses 899 nominal slots over 31 Pacific service days. Two devices
make 44,640 idle status polls and track two manual refreshes a day, each busy for ten
minutes. Those refreshes add up to 3,100 polls at the faster interval after subtracting
the idle polls they replace. Of the resulting 47,740 polls, assume 300 ask for an older
receipt. Allow 620 listings reads, 100 duplicate deliveries and 31 two-device dispatches.
The example uses about 220,000 commands and 0.30 GB of Redis REST bodies at the measured
fixture sizes, including 4,000 commands for other requests. Actual traffic depends on
feed size and use.

Run `npm run measure` alone against local Redis. The benchmark records the REST request
and response bodies and counts script calls, pipeline members and script-internal commands.
The production column adds `TIME` calls that the fixture clock skips. Compare the report
with provider billing in acceptance. [Local measurement results](measure/results.json).

| Measured path | Production commands |
| --- | ---: |
| Idle or latest-request status | 3 |
| Older-request status | 6 |
| Listings, before exhaustion, one read script | 9 |
| Rejected status / rejected listings | 2 / 3 |
| Hide / Undo | 17 / 12 |
| Hide of a watchlist opening | 17 |
| Scheduled scan, both sources `304`, full-day mean | 67 |
| Scheduled scan at 21:45 | 60 |
| First delivery of the day, with overnight pruning | 74 |
| Duplicate scheduled delivery, full-day mean | 11 |
| Refresh request | 12 |
| Manual scan, both sources `304` | 48 |
| Manual scan, one accepted body | 52 |
| Scheduled scan with a conflict reread and a concurrent hide | 90 |
| Scheduled scan followed by dispatch to two devices | 131 |
| Status recovery dispatch to two devices | 53 |
| Status recovery dispatch with 900 retained outbox entries | 38 |

**Enforced allowances and upper bound.** The store caps actual leases at 1,400 per rolling
31 days, including retries. Manual starts and their retries may use 472 of them, which
supports 8 refreshes a day with all three attempts for 19 days of the window, or about
15 starts a day throughout it. The remaining 928 starts are always available to the
29 nominal slots a day. Starts expire exactly 31 × 24 hours after admission. Across
spring DST a rolling window can touch 33 Pacific dates, but then its partial
dates fall near midnight. The gap from 22:00 to 08:00 exceeds the one-hour
clock change. At most 32 dates contribute slot windows, hence 32 × 29 = 928.
Scan admissions, scheduled admission calls and the manual cap count the same Pacific day. A day allows at most 116 scheduled admission calls:
29 slots, each with a first and a duplicate delivery and up to two waits. Dispatch
starts and delivery checks are capped at 24 and 64 per UTC day. Dispatch considers at
most 20 deliveries per run and starts at most once a minute. A limited dispatch leaves
unclaimed deliveries pending until a later invocation or their send-by time.

Admission charges its planned commands against 6,000 commands per Pacific day. Before
granting a lease it reserves a further 102 within that allowance. This covers two
complete reads, an early conflict and a full commit. A successful commit replaces the
64 reserved for it with its actual cost. A first-attempt success also releases
15 commands for the unused second read and 8 for the unused conflict. An abandoned or failed lease keeps the whole
reservation. Commit and failure scripts check their own command ceilings before
writing. A day at the owner's maximum still admits every nominal slot. That day has
29 slots, a duplicate and two waits per slot, and 8 manual refreshes. Each refresh
loses two leases before its third attempt succeeds. With a populated ledger and
a 2,401-opening publication that changed at every slot, the fixture charged 5,406 units.
A quota hold leaves the last publication readable and lets claimed work finish.

Status reads are charged in commands, 3 for a poll without a request receipt and 6 for
any poll that names one, against 4,600 per Pacific day. The latest receipt costs 3
commands and an older one costs 6. The client stops naming a receipt on completion
or after ten minutes. At 20-second timer intervals, eight full tracking windows
use about 240 named polls, or 720 additional units versus ordinary polls. Focus,
resumes and additional devices can increase this overhead within the daily allowance.

Listings reads and hides each use a token bucket that allows a burst of 240. The bucket then refills at 70 listings reads or 40 hides per
day, so a heavy day of triage does not lock out listings. Check each allowance before
reading the corresponding payload. Exhaustion returns `429` with the time the next read
is allowed. An open client shares one in-flight listings read per session across sign-in, polls,
focus and hold expiry. It waits for the reset, keeps its loaded publication and
continues expiring rows. The table assumes a UTC calendar billing month of at most 31 days.
It intersects at most 32 Pacific dates and 31 UTC dates. The table
uses 32 Pacific buckets for scan work and status, and 31 UTC buckets for dispatch.
A token bucket admits at most its burst plus 31 days of refill in a month. The calculation includes the conflict reread and assumes every
admitted poll is an idle poll at the largest status size.

| Work | Limit for the calculation | Commands | REST body bytes |
| --- | --- | ---: | ---: |
| Scan work | 32 × 6,000 commands. 1,400 starts, each with up to two 1.2 MB reads and two 1 MB commits | 192,000 | 6,160,000,000 |
| Scheduled admission requests | 32 × 116 calls of up to 30 KB. Commands are in scan work | | 111,360,000 |
| Status | 32 × 4,600 commands. Up to 1,533 polls a day of 17 KB | 147,200 | 833,952,000 |
| Listings | 240 + 31 × 70 = 2,410 reads. Up to 9 commands and 420 KB per read | 21,690 | 1,012,200,000 |
| Hide | 240 + 31 × 40 = 1,480 hides. Up to 17 commands and 6 KB per hide | 25,160 | 8,880,000 |
| Dispatch starts and reads | 31 × 24. Up to 19 commands and 1.21 MB per run | 14,136 | 900,240,000 |
| Delivery checks and subscription cleanup | 31 × 64. Up to 24 commands per check with a removal | 47,616 | 16,000,000 |
| Business scan (section 16.4) | 7 × 32 = 224 slot attempts. Up to 17 commands, 252 KB for reads and 415 KB for publication per attempt | 3,808 | 149,408,000 |
| Business reads (section 16.5) | 20 + 31 × 25 = 795 reads. Up to 6 commands and 165 KB per read | 4,770 | 131,175,000 |
| Other traffic | Operating allowance for enqueue, Undo and Unhide, denied and rejected calls, account changes and transport overhead | 26,000 | 474,000,000 |
| **Total** | | **482,380** | **9,797,215,000** |

The bound leaves 17,620 commands and 202,785,000 bytes of the free tier unallocated. The
business rows were funded by lowering the status allowance from 5,200 and the listings
refill from 90 a day.

A Business attempt costs up to 7 commands to begin, 1 to read the rows and 9 to
publish. This includes both scripts, two clock checks, two key type checks and
batched writes to the two hashes. Each byte allowance includes the request and
response bodies. With all nine metadata fields at 240 bytes each after JSON escaping,
248 KB of packed rows and a 160 KB board, the local fixture used 251,220 bytes
for begin and rows together and 412,310 bytes for publication.

The complete Hide path measured under 5 KB for both an ordinary opening and a
1,200-company requisition. The lookup returns only the boundary, up to two source
identifiers, a keep bit and fixed status fields. With the request scripts, bounded IDs
and version fields, 6 KB covers the path. Settings writes update both list mirrors
in the same hash command.

Publication sizing and the user-state caps keep subsequent reads within the payload
limits. The operating allowance covers counter checks on denied requests and the
transition of an existing slot ledger. Each denied request still consumes commands.
Track the operating allowance and provider usage in acceptance. The operator can pause new scans until the quota
resets. Provider throttling leaves the publication intact. A fresh read still
requires a responding store.

Use Hobby Node functions with Fluid Compute, 2 GB of memory and a 300-second scan
function limit. At 1,400 admitted starts and 220 seconds per lease plus dispatch,
isolated scan workers use about 171 GB-hours. At most two waiting workers per monthly
slot plus 248 manual waits of 60 seconds add about 69 GB-hours. A scan averaging 15
seconds with 1.5 CPU seconds would use about 12 GB-hours and 0.6 CPU hours at 1,400
starts before waits. The margins cover API calls and job setup. Measure decoded
memory peaks, actual active CPU and provisioned memory against Hobby's 4 CPU-hours,
360 GB-hours and 1 million invocations. Preview has no scan traffic or Redis access.
Local acceptance uses no cloud allowance. [Vercel Hobby allowances](https://vercel.com/docs/plans/hobby) ·
[Function memory](https://vercel.com/docs/functions/configuring-functions/memory).

## 14. Verification

### 14.1 Automated tests

Use Vitest for the named cases below. Run handler tests against the production Lua
scripts through the local Redis adapter. Pure grouping, time, validation and ranking
tests can also run without a store. Use Playwright on a local build at 390 × 844 and
desktop size.

The result must not depend on the time or the date of the run. To test this, set
`RADAR_LOCAL_START` to an ISO time. The local server then starts its clock at that time.

| Test | Expected behavior | Acceptance |
| --- | --- | --- |
| `classify.test.ts`, `locations.test.ts` | Fresh programmer analysts and safety engineering are excluded. US evidence and remote flags carry through candidate, routing and pairing inputs. | V4 |
| `normalize.test.ts`, `reqkey.test.ts`, `grouping.test.ts` | Fallback URL distinctions survive. Equal verified keys join. Distinct verified IDs and divergent shortlink metadata follow section 6.3. | V4 |
| `identity.test.ts`, `hide.handler.test.ts` | A watched continuation first becomes held at the earlier shortlink boundary. Unique assignment on splits. A disappears, X keeps A's identity. X moves to B, A's state stays on A. X is hidden, absorbed and restored. Verified reissue keeps age and state. Undo still finds its action after a verified merge. | V3, V5, V7 |
| `feed-validation.test.ts`, `source.handler.test.ts` | Optional metadata defaults, source dates, known off-season, shrink recovery, conditional snapshots, failed and later successful bootstrap, source withdrawal and capacity recovery. | V1, V5, V6 |
| `expiry.handler.test.ts`, `publication.handler.test.ts` | Age and display dates stay separate. An open tab and server reads expire at the boundary. Withdrawals return on their old clock. Retained matches survive compaction, failures and `304`. Material same-ID edits update the publication clock. | V1, V5, V6 |
| `scan.handler.test.ts` | Admission cutoff after waiting, final spacing, duplicates, lease and deadline fencing, worker loss, attempt counts, covered and missed slots, cooldown and quota. | V1, V2 |
| `alerts.handler.test.ts`, `push-endpoint.test.ts` | Atomic reservation, bootstrap eligibility, outbox recovery, no resend after claim, endpoint validation, no redirect, device removal and reservation merge. | V7 |
| `auth.handler.test.ts`, `isolation.handler.test.ts` | Sessions and throttling, origin checks, test route denial, no Preview authority or cache leak. | V8 |
| `view.test.ts` | Fit and order, watchlist and blocklist, flags, two-sentence explanations, and the "Company site" and "Unknown" platform labels. A repost is never New or in a fresh tier. | V4, V7 |
| `candidates.test.ts`, `normalize.test.ts`, `identity.test.ts`, `reposts.handler.test.ts`, `radar.spec.ts` | Match titles ignore `project` and word order. A closed twin marks a repost only within the location, term, 24-hour and 180-day rules, both ends included, and an open twin never does. A repost shows the Reposted chip and its first posting date with no New, `newCount` or alert. A queue beyond the dispatch limit, a stopped worker, a held card and a verified merge exercise commit cancellation, payload removal, pending counts, size and retries. Dispatch independently checks the mark. A missing or different numeric parse revision forces a full refresh, including after failure. Marks survive alias expiry, absence, compaction and watchlist rehydration without the twin. Both feeds recheck location and term edits, with and without the twin. Tests cover the carried 180-day limit, verified merges, splits, purges and pruning. A member repost date on or after the card posting date is ignored. A role both sources list with a `project` title variant is one card. | V3, V4, V7 |
| `usage.measure.ts` | A fresh shared requisition with 1,200 deciding companies fits the publication and commit limits. Its complete authenticated Hide stays within 6 KB. | V3, V5 |
| `watchlist-held.test.ts`, `watchlist-held.handler.test.ts` | Every listed watchlist opening that fits is published. A compacted alias requests a full body before expiry and the direct Apply target survives a delayed alias. A Denver group routes by deciding company. A watchlist addition between scans keeps a card through its boundary. A blocked or concurrently invalidated Hide fails. The store clock expires claims at the boundary. Stale first saves return the full defaults and fresh forms can remove a name. | V3, V5, V7 |

### 14.2 Live acceptance and local failure fixtures

Record the revision, environment, URL, time in Pacific and UTC, and redacted responses
for each check. Redact sessions, profile details, credentials and subscription data.
Run the real schedule, phone refresh, hide sync, and iPhone push flows on Production.
Run deterministic failures against actual local Redis under section 12. Feed fixtures
include independently assigned requisition labels and synthetic URLs. The labels
stay out of the grouping inputs.

| # | Check | Evidence and expected result |
| --- | --- | --- |
| V1 | Scheduled Production scan | Match a timer delivery to `scheduledAt`, execution ID, actual admission time, run ID, source outcomes, coverage and publication version. Capture a natural material change and matching UI update. Record a successful no-change case separately. Locally, overlap the last two slots, check the 15-minute minimum and 22:00 cutoff after waiting, include a usable coalesced run and a both-failed non-covering run, then record contention and missed outcomes. Check winter and summer UTC conversion. Verify a same-ID title or Apply edit advances `listingsUpdatedAt`. |
| V2 | Phone refresh and durable recovery | On the owner's phone capture `202`, request ID, queued or running status, changed publication and terminal outcome. Show shared cooldown on an independent session and record a separate no-change run. Locally terminate a claimed worker, expire its lease and recover that same request through a schedule with the tab closed. Observe the incremented attempt and terminal result. Submit the old commit after a replacement lease, and a commit after 200 seconds with its own lease still within 240 seconds. Both must lose the fence in Redis. Verify deadline and attempt-limit failures, and the atomic daily cap after cooldown. |
| V3 | Hide sync, merge, split and absorption | Two independent sessions show the card, the hide, the second device's new version and disappearance, Hidden and Undo. Locally hide one of two direct IDs, converge them on the same verified key, then undo the original action on the surviving ID. A second action must survive. Split an alias while the direct member stays listed and verify both IDs and state. Hide a standalone shortlink, absorb it, then restore its own placement and hide. |
| V4 | Distinct and duplicate openings | In Production, inspect known shared requisition keys and ordinary metadata matches on the live cards. Record member IDs, keys, resolved location filters, selected Apply URL and rendered counts. Compare local output to independent requisition labels. Fixtures include an ordinary single hit, a true duplicate with differing title or city-versus-state that appears twice, and a distinct same-title shortlink falsely joined into one card under the pending policy. Multiple matches absorb the shortlink. Distinct same-title direct keys and different fallback job fragments remain separate. The Summer shortlink and the Winter Amazon direct jobs stay separate. Keep every opaque and employer destination unrequested. |
| V5 | Expiry and retention | Record source posting or its absence, discovery, age reference and expiry boundary in an already open tab. Counts change without a version change. Re-date the same member and replace every member of a verified requisition. An unexpired reissue keeps the ID and times, and an expired one stays out. Add a new matching shortlink after the old direct row has actually compacted and check suppression through a reusable `304`. A distinct keyless match stays separate. Withdraw and relist before expiry. Cross an outage and confirm identity remains until seven days of known absence. Measure snapshots, publication and commit at bootstrap and after compaction. |
| V6 | Last valid results and source recovery | Record IDs, discovery times, publication time and source status through a one-sided first bootstrap, the peer's later accepted bootstrap, schema rejection, and dual outage spanning expiry. Intact snapshots support `304`. Remove an initialized snapshot and observe an unconditional GET, continued publication on recovery failure, then restored `200` and `304`. Force a nonfitting body and show the other source can commit, the rejected validator is unchanged and a later fitting body recovers. Exercise source disable and purge. |
| V7 | Alerts and transport | Two eligible openings and two subscribed devices yield four sends and two reservations. Verify no further sends on duplicate execution, verified reissue or regrouping. Exercise bootstrap-only and mixed bootstrap, Out of State, blocked and hidden cases, plus a concurrent hide or block before commit. Kill the scan worker after commit and before dispatch. The next worker sends still-pending deliveries. Kill a worker after claim and verify zero retries. Opt one device out and show the other still receives a new alert. Synthetic endpoints cover HTTPS, port, credentials, host and redirect rejection. Confirm real iPhone Home Screen opt-in, receipt, tap-through and opt-out. |
| V8 | Isolation and privacy | In Production, every fixture route returns `404` even with a valid session. Private APIs return `401` without a session and authenticated responses carry `no-store`. Confirm Preview has no store or production secret configuration, including from Marketplace injection, and cannot run fixture writes. Use a Production read before and after a local fixture mutation to verify no effect. Check sign-out clears client data and that the browser makes no automatic Apply requests. |

Record the measured scan duration, active CPU, provisioned and peak memory, store
commands, bandwidth and request size with the acceptance evidence.

## 15. Delivery

- Deploy with the Vercel CLI under Hobby and hand back the verified Production phone URL,
  acceptance evidence and measured budgets.
- Hobby allows at most 12 functions per deployment. The three push routes share
  `api/push/[action].ts`, which answers `404` for unknown actions before any session check.
- Inventory existing Vercel projects, databases and environment variables first.
  Obtain owner approval before reusing, overwriting or deleting existing work.
- Provision one Upstash Free database with Production-only credentials. Run the
  deterministic acceptance suite on local Redis before the Production checks.
- Enter the passphrase in a private prompt and keep only its scrypt hash. Generate
  VAPID keys locally and pipe them to Vercel without displaying them.
- On the owner's iPhone, add the site to the Home Screen and verify Web Push.

## 16. Business board

The Business tab lists internships that guests can browse on the same site. It never changes the software radar's sources, filter,
identity, publication or alerts. Section 13.2 accounts for the shared budget and the
reduced status and listings allowances.

### 16.1 Sources

| ID | List | Format | License |
| --- | --- | --- | --- |
| `coawp-business`, `coawp-finance` | COAWP US Business and US Finance 2027 | `listings.json` | CC BY 4.0 |
| `headcount` | Headcount Labs business-finance-internships | `data/jobs.csv` (RFC 4180) | ODbL 1.0 |
| `jobright-*` | Jobright Business Analyst, Account, Consultant, Marketing, Sales, Management | README table | none stated |

- COAWP and Headcount Labs link to employer pages. Jobright links to its own job pages,
  which its robots.txt allows; the radar never fetches them.
- Excluded: The Trackr (Terms of Use v2.0 section 11.3 forbids automated extraction),
  BellAveGo (no apply links, no license, city-only locations) and likhie (stale since
  July 2026).
- Credit and licenses are in `public/sources.txt` and in the board's footer.

### 16.2 Filter

- Keep COAWP `internship` and `co_op` rows; the other lists are internship lists.
- Drop technical roles (software, engineering, IT support, data science), graduate-only
  roles (PhD, MBA, master's without a bachelor's option), law-school roles and new-grad
  or full-time roles.
- Drop a row only when every year it names is before 2027. Show 2027 and later terms.
- Pair seasons and years within each clause in either order. Share a single year
  across seasons when the text gives only one year.
- Keep US and US-remote locations and show only those. Keep rows with no known location.
  Resolve geography independently of a remote prefix. Explicit foreign locations
  remain excluded. Headcount accepts Remote, true, yes and 1 as remote flags.
- The title sets the family: finance, accounting, consulting, marketing, sales, HR,
  analytics, operations, else the COAWP category, else general.

### 16.3 Merge

Sources merge in rank order (COAWP business, COAWP finance, Headcount Labs, then
Jobright). Two rows join when they share a requisition key from the apply URL with the
same company, or the same company, comparison title and a resolved location key. A row
with no known location joins only by requisition key. Joins are transitive. The first
live source gives the shown fields including remote status. Use the first available
link, the earliest live posting date and the union of live terms and sources.

Each Jobright contribution expires 30 days after its own posting date. Keep the
members of multi-row groups with Jobright support inside the packed board. On read,
remove expired members, regroup the survivors and recompute their displayed fields.
This can split a group that lost its bridge. The read then returns each part, also above
2,000 openings. A Jobright-only opening disappears when its last supporting row
expires. The board is sorted newest first and holds at most 2,000 openings and 160 KB
packed; `total` counts openings before those bounds.

`left` is the number of listed rows that a list cap (section 16.4) or a board bound keeps
off the board. A listed row is on the last accepted version of its list, matches the
filter and has not expired. A row that has left its Jobright list can stay on the board,
but it does not count. An opening that a bound cuts counts only its listed rows. A row
over a list cap counts even if another list puts the same opening on the board. The scan
stores the number as `over`, and the part of it that expires as `overExpires`. The read
subtracts the rows that have expired and returns `left`. The page shows this number. It
does not call the board the newest openings, because each list stops at a different date.

A board has no `over` if an older version stored it, or if it has a list that an older
version stored (section 16.4). The response then has no `left`, and the page shows no
number.

### 16.4 Scan

- Runs in the scheduled scan function after the software scan, only on the Pacific :00
  slots at 08, 10, 12, 14, 16, 18 and 20, and only when this invocation's software scan
  was admitted with a scheduled lease for the exact delivered slot. Duplicate deliveries,
  manual recovery, quota holds and budget blocks skip it.
- The slot time is the generation. Begin records one attempt per generation and
  refuses a generation at or below the last attempt. Publication requires both the
  latest attempt and the unchanged publication generation observed at begin. The
  script checks the arguments, key types and store time before writing rows,
  metadata and board together.
- Allow 296 seconds from function entry. Start Business only with at least 15 seconds
  left. Stop at the earlier of 45 seconds of Business work or 6 seconds before the
  invocation deadline. Begin and publication enforce the same absolute cutoff with
  Redis TIME. Abort pending I/O and terminate the separate parsing, compression and
  merge worker at the cutoff. Each fetch has at most 12 seconds and 3 MB (COAWP),
  1 MB (Headcount Labs) or 512 KB (Jobright).
- Make one conditional GET per eligible source per attempt with the section 3 backoff
  on `403` and `429`. Each metadata field including its outer JSON encoding fits in
  240 bytes. Omit an oversized ETag in full and fetch unconditionally next time.
  Failed sources retain the last good validator when it fits and retry unconditionally.
  If all sources return `304`, remain in backoff or repeat an identical failure,
  only the attempt marker changes. A new shrink count or backoff deadline is a change.
- The metadata of each list has the revision of the code that stored it. For a list from
  another revision, the next attempt sends no validator. It reads the list in full and
  stores it again, once. Raise the revision when stored rows or counts change their
  meaning.
- A failed fetch, a schema or header change, more than 2% malformed rows, or an empty
  list where rows existed is a failure. A list under 40% of a previous count of at least
  50 is a failure until it repeats three attempts in a row. A failed source keeps its
  last rows and shows as unavailable. Validate required fields, supplied dates,
  CSV quoting and table widths before filtering. A pipe inside a linked company
  or title belongs to the label.
- Jobright lists only seven days, so its rows stay until 30 days after their posting date.
  The store marks a row that has left its list as `gone`. The mark goes away if the list
  has the row again.
- Keys: `biz:meta` (per-source state, ETag, revision and counts, plus the generations),
  `biz:rows` (packed rows per source) and `biz:board`. Each source's rows have an exact
  packed cap (COAWP business 80 KB, COAWP finance 50 KB, Headcount Labs 40 KB, each
  Jobright list 13 KB, 248 KB in all). The newest rows that fit are kept. `capped` is the
  number of listed rows that did not fit. For a Jobright list, `biz:rows` also has the
  times at which those rows expire.

### 16.5 Access

- `RADAR_GUEST_PASS_HASH` holds a second scrypt hash. Sign-in checks the owner hash first.
  A guest session lives under separate keys and is honored only while the hash is set.
  Only an owner sign-in clears the failed-login counter for its address. A good guest
  sign-in takes back its own attempt only, so guests do not use up the owner's attempts
  and wrong passphrases still reach `429`.
- Every owner route keeps its owner-only session check, so a guest gets `401` everywhere
  except `GET /api/listings?board=business`, which shares the listings function (12
  function limit) and `POST /api/logout`.
- A guest sign-in also sets `__Host-radar_role=guest`, readable by the page, so the page
  opens the guest view without a request. It is not a credential. Sign-out, owner
  sign-in and Sign out everywhere clear it. A guest tab reloads when another tab signs
  out or the cookie is gone. If the marker is missing, a guest board response
  restores the guest view and marker without another board read.
- Guests see only the board and Sign out. "Sign out everywhere" by the owner ends owner
  and guest sessions in one script that reads both indexes before deleting any
  tokens. On failure the page reports an error and stays
  signed in. Removing the hash cuts guests off at once.
- The owner's Business tab loads no software listings and polls no status while open.
  Delayed Hide, Undo and Settings responses defer any required listings read until
  the owner returns to the software radar.
- Board reads draw on their own allowance: a burst of 20, then 25 a day, shared by all
  viewers (section 13.2).
