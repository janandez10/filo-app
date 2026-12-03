# 🎲 Ludo League

Available on the web and Android (8.0+).

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/janandez10/filo-app)

Real-time online Ludo with coin stakes, weekly seasons and leaderboards, in the style of Matatu League.

## Features

**Accounts**
- Create an account with your full name, email, an **MTN or Airtel Uganda** phone number and a strong password (8+ characters with upper case, lower case, a number and a symbol). A unique @handle is made from your name.
- The email is checked for a real mail domain, then **verified with a 6-digit code** sent by email. The phone number is checked against MTN (076/077/078/079) and Airtel (070/074/075) prefixes, then verified by SMS code.
- **Log in** with your verified phone number and password. Your name replaces "Guest" everywhere once you're logged in.
- **Forgot password**: get a reset code by email and choose a new password. All sessions are logged out.
- Passwords are hashed with scrypt, codes expire after 10 minutes with a 5-attempt limit, sessions use HttpOnly cookies, and login, sign-up and code requests are rate-limited.

**Game**
- A classic 15×15 Ludo board (red, blue, yellow, green yards, star safe squares, home columns), with a 3D dice you tap to roll.
- A **20-second turn timer** with a countdown ring. When time runs out, the turn is auto-played. Three timeouts in a row forfeit an online match.
- Standard rules: a 6 brings a token out, 6s, captures and getting a token home earn an extra roll, three 6s lose the turn, and you need the exact roll to finish.

**Online play (Matatu League-style)**
- **Play Online** opens a list of everyone online, each with **their stake** (200, 500, 1,000 or 2,000 coins) and Free/Playing status. Tap a free player, confirm, and they get 30 seconds to accept — then a single game starts at that stake.
- The stake tabs filter the list and set **your** stake, which is what other players see next to your name. **Find match** pairs you with anyone at your stake.
- Extra modes: **Knockout** (first token home wins) and **Party** (4 players). Every match is one game — there are no best-of series.
- The server runs every online game, so players can't cheat on dice or moves. Reconnecting puts you back into your match.
- The winner takes the pot minus the house fee. Wins earn season points.
- **Seasons** end every Wednesday at 12:00 PM EAT. The page shows standings, "your position", season bonus prizes and a countdown.
- A live **ticker** announces winners, plus emotes during matches.
- **Wallet**: your balance is the money you **deposit with MTN MoMo or Airtel Money** plus your winnings (1 UGX = 1 coin; no free coins by default — set `WELCOME_COINS` / `DAILY_COINS` to bring them back). Also points, savings and withdrawals. An admin confirms each deposit and withdrawal.

**Offline play**: Quick Play vs the computer, 4-player AI, and Pass & Play on one device.

## Run it

You need **Node.js 22.13 or newer**. Locally the app needs no packages: it uses Node's built-in `node:sqlite`. When `DATABASE_URL` is set it uses PostgreSQL through the `pg` package (`npm install`).

```bash
cp .env.example .env      # then edit it
npm start                 # http://localhost:3000
npm test                  # engine + validation tests
```

Without SMTP or SMS settings, the app runs in development mode. Verification codes are printed in the server console, and with `DEV_EXPOSE_CODES=true` they're also shown on screen.

### Turning on real email codes
Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `MAIL_FROM` in `.env`. Any SMTP provider works (Gmail with an App Password, Zoho, Brevo, Mailgun, SendGrid).

### Turning on real SMS codes (MTN / Airtel UG)
Create an [Africa's Talking](https://africastalking.com) account, then set `AT_USERNAME`, `AT_API_KEY` and optionally `AT_SENDER_ID`.

## Database access

Tables: `users`, `verification_codes`, `sessions`, `matches`, `transactions` and `season_points`.
- **Hosted (Render + Neon):** the data is in your Neon PostgreSQL database. Open the **SQL Editor / Tables** view in the Neon console, or connect any Postgres client (TablePlus, DBeaver, `psql`) with the connection string.
- **Local:** one SQLite file, `data/ludo-league.db`.

- **Admin panel**: set `ADMIN_KEY` in `.env`, then open **`/admin`**. From there you can browse users, transactions and matches, approve or reject deposit and withdrawal requests, adjust coins, and export users to CSV.
- **Local file**: open it with [DB Browser for SQLite](https://sqlitebrowser.org), or use `sqlite3 data/ludo-league.db`.

Passwords and codes are stored only as hashes.

## Android app (APK, Android 8.0+)

The `android/` folder is a native Android app (minimum Android 8.0, API 26). It wraps Ludo League in a WebView:
- It opens your Ludo League server for login, online play and the wallet. Back, cookies and the keyboard work the way they do in a native app.
- The web client is **bundled inside the APK**. With no internet, or no server set yet, the app opens in **offline mode** with Quick Play, 4-Player AI and Pass & Play.
- The server address is built into the app at build time and isn't shown or editable inside it. To point a build at another server, set the `SERVER_URL` repository variable and re-run the build.

**Download:** every push to `main` builds a signed APK with GitHub Actions and publishes it on the repo's **Releases** page (`LudoLeague-vX.Y.Z.apk`). Open that page on your phone, download the APK and install it (allow "Install unknown apps" when asked).

**Default server:** add a repository variable `SERVER_URL` (Settings → Secrets and variables → Actions → Variables) and the next build opens that server automatically.

**Signing:** builds are signed with `android/keystore/ludo-league.jks`, password `ludoleague`. That's fine for sharing the APK directly. Before publishing on Google Play, create your own private keystore and add these repository secrets: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`.

**Build locally:** open `android/` in Android Studio, or run `cd android && ./gradlew assembleRelease`. You need the Android SDK and JDK 17.

## Computer opponents (teams)

Offline games pit you against football clubs defined in `public/js/teams.js`, each with a drawn shield badge. Edit that file to rename the teams, change their colours or emblems, or point `badge` at your own image file (only artwork you have the rights to use).

## Deploying (free: Render + Neon)
1. **Database** — sign up at [neon.tech](https://neon.tech), create a project (region: *AWS Europe Frankfurt*), and copy the **connection string** (`postgresql://…?sslmode=require`).
2. **Server** — click **Deploy to Render** above (or Render → New → Blueprint → this repo). `render.yaml` sets everything up; paste `DATABASE_URL`, `PUBLIC_URL` (your `https://….onrender.com` address), the SMTP and Africa's Talking values when asked. `APP_SECRET` and `ADMIN_KEY` are generated — find `ADMIN_KEY` under the service's **Environment** tab to open `/admin`.
3. **App** — set the repository variable `SERVER_URL` to the Render address and re-run the *Build Android APK* workflow so the app opens your server by default.

Render's free plan sleeps after 15 minutes without visitors; the first request after that takes ~30–60 s to wake it. Tables are created automatically on first start.

Any other Node 22 host with WebSockets works too (Railway, Fly.io, a VPS): set `NODE_ENV=production`, `APP_SECRET`, `PUBLIC_URL`, `DATABASE_URL` (or keep the SQLite file on a persistent disk) and your SMTP/SMS keys, and serve over HTTPS.

## Project layout
```
server/   index.js (HTTP + WebSocket), routes.js (API), game-server.js (lobby, stakes, challenges, rooms, timers),
          db.js (PostgreSQL or SQLite), security.js, validators.js, mailer.js (SMTP), sms.js (Africa's Talking), ws.js, season.js
public/   index.html + js/ (app, auth, game, board, engine shared with the server), css/, admin.html
test/     node:test suites
```

> Real-money deposits and withdrawals are recorded as requests for manual processing. Wire up MTN MoMo / Airtel Money APIs, and check Uganda's gaming regulations, before taking real money.

## MTN Mobile Money (MoMo) payments

Deposits from MTN numbers use MoMo **Collection** (`requestToPay`): the player's phone shows an MTN prompt and they enter their PIN there — the app never sees it. Coins are credited only after MTN confirms (the server asks MTN for the status; a background check also runs every 10 s). MTN withdrawals use **Disbursement** (`transfer`) when an admin approves them. Airtel numbers stay on manual admin approval.

Set on Render (all optional — without them everything stays manual):

| Variable | Meaning |
| --- | --- |
| `MOMO_ENV` | `sandbox` (default) or `mtnuganda` (live) |
| `MOMO_COLLECTION_SUB_KEY` / `_USER` / `_KEY` | Collection subscription key, API user, API key |
| `MOMO_DISBURSEMENT_SUB_KEY` / `_USER` / `_KEY` | Same for Disbursement |
| `MOMO_CURRENCY` | `EUR` in sandbox (default), `UGX` live |
| `MOMO_BASE_URL` | Override (default sandbox: `https://sandbox.momodeveloper.mtn.com`, live: `https://proxy.momoapi.mtn.com`) |

Sandbox keys: `node scripts/momo-sandbox-setup.mjs <primary-key> collection`. Live keys come from MTN after business onboarding.
