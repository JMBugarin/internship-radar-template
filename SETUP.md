# Setup

These steps put the radar online as it is. You get the software radar and the **Business** tab, which shows business internships from nine public lists. You need about 30 minutes and no software on your own computer: everything runs in your browser.

Use `SETUP_PROMPT.md` instead only if you want business roles ranked against your résumé, with alerts, in place of software roles.

## 1. Accounts

1. **GitHub.** Make your own private copy of this repository: on its page, click **Use this template** → **Create a new repository** → **Private**.
2. **Vercel.** Go to <https://vercel.com/signup>, choose **Hobby**, and sign up with GitHub. Never enter a card; everything here is free.

## 2. Open a terminal in your browser

In your new repository on GitHub, click **Code** → **Codespaces** → **Create codespace on main**. An editor opens with a terminal at the bottom. Type each command below into that terminal and press Enter.

```sh
npm ci
mkdir -p .private && chmod 700 .private
npx vercel login
npx vercel link
npx vercel git connect
```

- `vercel login` shows a link. Open it and approve.
- `vercel link` asks a few questions: choose your account, then **create a new project** and accept the defaults.
- `vercel git connect` makes every change you save on GitHub redeploy the site.

## 3. Add the free database

1. Open <https://vercel.com/dashboard> and click your new project.
2. Go to **Storage** → **Create Database** → **Upstash for Redis** (Upstash, Serverless DB).
3. Choose the **Free** plan and any US region, and create it.
4. When asked which environments to connect, tick **Production** only.

## 4. Add your secrets

Run these in the Codespace terminal. None of them prints a secret on screen.

**Passphrase**, at least 12 characters. You'll type it to sign in to the site.

```sh
read -rs -p "Choose a passphrase (12+ characters): " P && printf '%s' "$P" > .private/pass && unset P && chmod 600 .private/pass && echo
npm run -s provision -- pass-hash .private/pass | npx vercel env add RADAR_PASS_HASH -e production --sensitive
rm .private/pass
```

**Optional guest access.** To share only the Business board, repeat the three passphrase commands with a different passphrase and replace `RADAR_PASS_HASH` with `RADAR_GUEST_PASS_HASH`. Leave the guest variable unset to keep the site owner-only. Redeploy after changing either variable.

A new guest passphrase does not sign out the guests you already let in. A guest session lasts up to 180 days. To end all of them, redeploy with the new passphrase first. Then open **Settings** on the site and press **Sign out everywhere**. That signs you out too. If you only remove the guest variable, the old sessions work again as soon as you set it again.

**Phone alert keys.** Replace `you@example.com` with your email in the last line.

```sh
npm run -s provision -- vapid .private
npx vercel env add VAPID_PUBLIC_KEY -e production < .private/vapid-public
npx vercel env add VAPID_PRIVATE_KEY -e production --sensitive < .private/vapid-private
printf 'mailto:you@example.com' | npx vercel env add VAPID_SUBJECT -e production
```

**Résumé profile.** This drives ranking and the "why it fits" lines.

1. Run `cp profile.example.json .private/profile.json`.
2. Open `.private/profile.json` in the editor and rewrite it from your résumé:
   - `gradDate` is your graduation month, as `YYYY-MM`.
   - Each specialty has a `weight` from 0 to 60 and one `evidence` sentence about real work.
   - `skills` holds up to 40 entries. Each `pattern` is matched against job titles.
3. Run:

```sh
npm run -s provision -- profile .private/profile.json | npx vercel env add RADAR_PROFILE -e production --sensitive
```

## 5. Go live

```sh
npx vercel deploy --prod
```

The last line printed is your site's address. Open it, sign in with your passphrase and press **Refresh**. Scans run every 30 minutes from 08:00 to 22:00 Pacific.

**Refresh** does not fill the Business tab. Its first scan runs at the next even hour from 08:00 to 20:00 Pacific. If your site goes live after 20:00, the tab is empty until 08:00.

## 6. Alerts on your phone

- **iPhone:** open the site in Safari. Tap **Share** → **Add to Home Screen**. Open the radar from the Home Screen, go to **Settings** and turn on alerts.
- **Android:** open the site in Chrome, go to **Settings** and turn on alerts.

## Later

- Change your watchlist and blocklist on the site's **Settings** page.
- For other changes, see `TWEAKS.md`. Edit on GitHub and commit; Vercel redeploys on its own.
- To change the profile, edit `.private/profile.json` in your Codespace and run the profile command again with `--force` added. Then run `npx vercel deploy --prod`.
- Codespaces are free for a limited number of hours each month. Stop yours from <https://github.com/codespaces> when you're done.
