# SAT Scrim Studio (`orkunxl-scrim-bot`)

An open-source, self-hosted **Esports Scrim & Tournament Automation Studio** built with TypeScript, Discord.js, Express, Socket.IO, and `@napi-rs/canvas`.

Designed for PUBG Mobile Emulator and competitive gaming communities, SAT Scrim Studio combines a fast Discord scrim bot, a real-time web control panel, automated server-side PNG leaderboard/slot/result rendering, Google Sheets synchronization, and a live 1920×1080 OBS browser overlay—with zero paid SaaS lock-in.

## Sample Outputs

Generated automatically on the server via `@napi-rs/canvas` and posted directly to Discord:

| Slot List | LiveScore Table | Final Result |
| :---: | :---: | :---: |
| ![Slot List](docs/screenshots/slot-table.png) | ![LiveScore Table](docs/screenshots/livescore-table.png) | ![Final Result](docs/screenshots/final-result.png) |

## Key Features

- **Discord Scrim Bot (`!` commands):**
  - **Command-free Logo Uploads:** Teams drop their team name + logo image into the configured `#logo-upload` channel for automatic registration and canvas rendering.
  - **Automated Slot & Check-in Management:** Assigns slots and roles automatically from check-in reactions (`!pass`, `!slot`, `!slot2`).
  - **Server-Side PNG Rendering (`@napi-rs/canvas`):** Generates branded high-resolution Slot, LiveScore (purple/turquoise themes with team logos), and Final Result PNG tables and posts them directly to Discord channels (`!livescore`, `!result`).
  - **Room & Channel Utilities:** Quick room ID/password announcements, role management, and channel lock/unlock commands.
- **Web Control Panel (`http://localhost:3000`):**
  - Keyboard-first match entry, instant paste-to-table parsing, one-click PNG export, and direct Discord publishing.
  - Real-time Google Sheets auto-pull before generating live/result/slot graphics.
- **Real-Time OBS Broadcast Overlay (`http://localhost:3000/overlay.html`):**
  - Transparent `1920×1080` Browser Source powered by Socket.IO WebSockets for zero-refresh live tournament broadcasts.
- **Flexible Deployment:**
  - Runs locally with `npm run dev`, or 24/7 via Cloudflare Workers (`wrangler.jsonc`) + Oracle Cloud / VPS + Caddy HTTPS.

## Tech Stack

- **Runtime & Language:** Node.js, TypeScript (`tsx`)
- **Bot & Real-Time:** `discord.js` v14, `express` v5, `socket.io` v4
- **Graphics & Rendering:** `@napi-rs/canvas`
- **Validation & AI:** `zod`, `@google/genai`
- **Edge & Deployment:** Cloudflare Workers (`wrangler`), Caddy HTTPS

## Quick Start

```bash
# 1. Clone the repository
git clone https://github.com/orkundias-web/orkunxl-scrim-bot.git
cd orkunxl-scrim-bot

# 2. Install dependencies
npm install

# 3. Configure environment variables
cp .env.example .env
# Add your DISCORD_TOKEN and optional settings in .env

# 4. Run locally
npm run dev
```

Open `http://localhost:3000` for the Web Studio and `http://localhost:3000/overlay.html` for the OBS Browser Source.

## Contributing

Contributions, bug reports, and feature requests are welcome! Feel free to open an issue or submit a pull request.

## License

This project is licensed under the [MIT License](LICENSE).
