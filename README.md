# Internship Radar

A private website that checks public internship lists every 30 minutes during the day, keeps the roles that fit you, ranks them against your résumé and can send alerts to your phone. It runs on free plans: Vercel Hobby for the site and one free Upstash database.

Out of the box it looks for **software engineering** internships, using two GitHub lists (SimplifyJobs and vanshb03). To use it for other roles, such as finance, consulting or marketing, use `SETUP_PROMPT.md`.

## What's in here

| File | What it's for |
| --- | --- |
| `SETUP_PROMPT.md` | A full set of instructions to paste into a coding agent or chat app. It makes your copy, converts the radar to business internships and puts it online for you. |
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
