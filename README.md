# 🎲 Ludo League

Available on the web, Android (8.0+) and Windows 10/11.

Real-time online Ludo with coin stakes, weekly seasons and leaderboards, in the style of Matatu League.

## Features

**Accounts**
- Create an account with username, email, an **MTN or Airtel Uganda** phone number and a strong password (8+ characters with upper case, lower case, a number and a symbol, and not containing the username).
- The email is checked for a real mail domain, then **verified with a 6-digit code** sent by email. The phone number is checked against MTN (076/077/078/079) and Airtel (070/074/075) prefixes, then verified by SMS code.
- **Log in** with username, verified phone number and password.
- **Forgot password**: get a reset code by email and choose a new password. All sessions are logged out.
- Passwords are hashed with scrypt, codes expire after 10 minutes with a 5-attempt limit, sessions use HttpOnly cookies, and login, sign-up and code requests are rate-limited.

**Game**
- A classic 15×15 Ludo board (red, blue, yellow, green yards, star safe squares, home columns), with a 3D dice you tap to roll.
- A **20-second turn timer** with a countdown ring. When time runs out, the turn is auto-played. Three timeouts in a row forfeit an online match.
- Standard rules: a 6 brings a token out, 6s, captures and getting a token home earn an extra roll, three 6s lose the turn, and you need the exact roll to finish.

**Online play (Matatu League-style)**
- Lobby with stakes of 200, 500, 1,000 or 2,000 coins, a list of online players with Free/Playing status, and the option to challenge a player directly.
- Modes: **Quick Play** (one game), **Battle** (best of 3), **Knockout** (first token home wins) and **Party** (4 players).
- The server runs every online game, so players can't cheat on dice or moves. Reconnecting puts you back into your match.
- The winner takes the pot minus the house fee. Wins earn season points.
- **Seasons** end every Wednesday at 12:00 PM EAT. The page shows standings, "your position", season bonus prizes and a countdown.
- A live **ticker** announces winners, plus emotes during matches.
- **Wallet**: balance, points, savings balance, daily free coins, and buy-coins/withdraw requests through MTN MoMo or Airtel Money. An admin approves each request.

**Offline play**: Quick Play vs the computer, Battle AI (best of 3), 4-player AI, and Pass & Play on one device.

## Run it

You need **Node.js 22.13 or newer**. There's nothing to install: the app uses only Node's built-in modules, including `node:sqlite` for the database.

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

All data lives in one SQLite file, `data/ludo-league.db`. It has these tables: `users`, `verification_codes`, `sessions`, `matches`, `transactions` and `season_points`.

- **Admin panel**: set `ADMIN_KEY` in `.env`, then open **`/admin`**. From there you can browse users, transactions and matches, approve or reject deposit and withdrawal requests, adjust coins, and export users to CSV.
- **Direct access**: open the file with [DB Browser for SQLite](https://sqlitebrowser.org), or use `sqlite3 data/ludo-league.db`.

Passwords and codes are stored only as hashes.

## Android app (APK, Android 8.0+)

The `android/` folder is a native Android app (minimum Android 8.0, API 26). It wraps Ludo League in a WebView:
- It opens your Ludo League server for login, online play and the wallet. Back, cookies and the keyboard work the way they do in a native app.
- The web client is **bundled inside the APK**. With no internet, or no server set yet, the app opens in **offline mode** with Quick Play, Battle AI, 4-Player AI and Pass & Play.
- **Server settings** on the offline screen let you set your server address, such as `https://ludo.yourdomain.com` or `http://192.168.1.10:3000` on Wi-Fi.

**Download:** every push to `main` builds a signed APK with GitHub Actions and publishes it on the repo's **Releases** page (`LudoLeague-vX.Y.Z.apk`). Open that page on your phone, download the APK and install it (allow "Install unknown apps" when asked).

**Default server:** add a repository variable `SERVER_URL` (Settings → Secrets and variables → Actions → Variables) and the next build opens that server automatically.

**Signing:** builds are signed with `android/keystore/ludo-league.jks`, password `ludoleague`. That's fine for sharing the APK directly. Before publishing on Google Play, create your own private keystore and add these repository secrets: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`.

**Build locally:** open `android/` in Android Studio, or run `cd android && ./gradlew assembleRelease`. You need the Android SDK and JDK 17.

## Windows app (Windows 10 / 11)

The `desktop/` folder is an Electron app with the same behaviour as the Android app: it opens your server, falls back to offline games when the server can't be reached, and has **Server settings** on the offline screen. It opens maximised, **F11** toggles full screen, and the ⛶ button in a game does the same.

Every build publishes three files on the Releases page: a 64-bit installer, a 32-bit installer for older Windows 10 PCs, and a portable `.exe` that runs without installing. The app isn't code-signed yet, so Windows SmartScreen asks for confirmation the first time (**More info → Run anyway**).

To run it from source: `cd desktop && npm install && npm start`.

## Computer opponents (teams)

Offline games pit you against football clubs defined in `public/js/teams.js`, each with a drawn shield badge. Edit that file to rename the teams, change their colours or emblems, or point `badge` at your own image file (only artwork you have the rights to use).

## Deploying
Any host that runs Node 22 and supports WebSockets works (Render, Railway, Fly.io or a VPS). Set `NODE_ENV=production`, `APP_SECRET`, `PUBLIC_URL` and your SMTP and SMS keys, serve over HTTPS, and keep `data/` on a persistent disk.

## Project layout
```
server/   index.js (HTTP + WebSocket), routes.js (API), game-server.js (lobby, matchmaking, rooms, timers),
          db.js, security.js, validators.js, mailer.js (SMTP), sms.js (Africa's Talking), ws.js, season.js
public/   index.html + js/ (app, auth, game, board, engine shared with the server), css/, admin.html
test/     node:test suites
```

> Real-money deposits and withdrawals are recorded as requests for manual processing. Wire up MTN MoMo / Airtel Money APIs, and check Uganda's gaming regulations, before taking real money.
