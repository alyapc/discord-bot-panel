---
title: Discord Bot Web Panel
emoji: 🤖
colorFrom: indigo
colorTo: purple
sdk: docker
app_port: 7860
pinned: false
---

# Discord Bot Web Controller

Mobile-responsive web dashboard to connect and manage multiple **official Discord Bot Tokens** (using `Bot` authorization via Discord REST & Gateway v10).

## Features
- **Multi-Bot Switcher**: Add and switch multiple official Discord Bot Tokens; saved locally in your browser so bots auto-reconnect on reload.
- **Live Status & Streaming Badge**: Set Online, Idle, DND, or Invisible status plus `Playing`, `Streaming` (Twitch/YouTube URL), `Listening`, `Watching`, or `Competing` presence live.
- **Server, Channel & DM Chat**: Browse servers and text channels, open DMs by User ID, read live incoming messages, send messages/replies/rich embeds, and delete bot messages.
- **Auto-Reply Rules**: Configure per-bot trigger rules (`startsWith`, `exact`, `contains`) directly in the UI.
- **5-Minute Keep-Alive**: Built-in 5-minute `/api/health` ping in the UI and `RENDER_EXTERNAL_URL` self-ping in `server.js`.

## Run Locally on Windows
Double-click `start.bat` (or run `DiscordBotPanel.exe`) and open `http://127.0.0.1:4848/`.

## Deploy on Render or Hugging Face Spaces
- **Render**: Connect this folder via GitHub using `render.yaml` (`npm install` / `npm start`, health check `/api/health`).
- **Hugging Face Spaces**: Create a new **Docker** Space and upload `Dockerfile`, `package.json`, `server.js`, `README.md`, and `web/`. Add `PANEL_PASSWORD` under **Settings > Variables and secrets** to protect your panel.
