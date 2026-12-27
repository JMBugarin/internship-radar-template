# Internship Radar

A private website that checks public internship lists every 30 minutes during the day, keeps the roles that fit you, ranks them against your résumé and can send alerts to your phone. It runs on free plans: Vercel Hobby for the site and one free Upstash database.

The software radar ranks internships from SimplifyJobs and vanshb03. The **Business** tab scans nine public lists seven times a day, from 8 AM through 8 PM Pacific. Its filters and listings are separate from your résumé, saved settings and software alerts.

Guests can browse only the business board. Guest access is off until you set a separate `RADAR_GUEST_PASS_HASH` using the same hashing procedure as the owner passphrase. Use a different passphrase. See [setup](SETUP.md) and [the access rules](SPEC.md#16-business-board).

![Business internships with sample listings and filters](docs/business.png)

## What's in here

| File | What it's for |
| --- | --- |
| `SETUP_PROMPT.md` | A full set of instructions to paste into a coding agent or chat app. It makes your copy, customizes the ranked radar for business internships and puts it online for you. |
| `SETUP.md` | Click-by-click steps to put the software-engineering version online yourself. |
| `TWEAKS.md` | Which file to change for locations, scan times, role types, the watchlist and your résumé profile. |
| `profile.example.json` | The shape of the résumé profile the radar uses for ranking. Your real one is never committed. |
| `SPEC.md` | The full design: sources, filters, deduplication, alerts, privacy and free-tier limits. |

## Get your own copy

1. On this repository's GitHub page, click **Use this template**, then **Create a new repository**.
2. Choose your own account, name it, and pick **Private**.
3. Follow `SETUP.md` for software roles as they are. For business roles, skip these steps: paste `SETUP_PROMPT.md` into a coding agent or chat app and it handles everything, including the copy.

## Privacy

- Your résumé profile, password hash and alert keys are kept only in Vercel's encrypted environment settings.
- `.private/` and `.env*` files are ignored by git and never uploaded.
- The site asks for your passphrase and tells search engines not to index it.
