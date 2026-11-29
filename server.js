"use strict";

const http = require("http");
const https = require("https");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, execFile, execFileSync } = require("child_process");
const WebSocket = require("ws");

let Voice = null;
try {
  Voice = require("@discordjs/voice");
} catch (_) {
  Voice = null;
}

let ytDlpVersion = "";
try {
  ytDlpVersion = execFileSync("yt-dlp", ["--version"], { encoding: "utf8", timeout: 4000 }).trim();
} catch (_) {
  ytDlpVersion = "";
}
let denoVersion = "";
try {
  denoVersion = execFileSync("deno", ["--version"], { encoding: "utf8", timeout: 4000 }).split(/\r?\n/)[0].trim();
} catch (_) {
  denoVersion = "";
}

const PORT = Number(process.env.PORT || 4848);
const HOST = process.env.HOST || "0.0.0.0";
const PANEL_PASSWORD = process.env.PANEL_PASSWORD || "";
const RENDER_EXTERNAL_URL = process.env.RENDER_EXTERNAL_URL || "";
const WEB_ROOT = path.join(__dirname, "web");
const SNOWFLAKE_RE = /^\d{15,22}$/;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon"
};

const bots = new Map();

function isAuthorized(req) {
  if (!PANEL_PASSWORD) return true;
  return (req.headers["x-panel-key"] || "") === PANEL_PASSWORD;
}

function sendJson(res, status, data) {
  const raw = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(raw)
  });
  res.end(raw);
}

function sendRawJson(res, status, raw) {
  const body = raw || "{}";
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

function readBodyBuffer(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (maxBytes && total > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readBody(req) {
  const buf = await readBodyBuffer(req, 2 * 1024 * 1024);
  return buf.toString("utf8");
}

function callDiscord(token, method, apiPath, bodyStr) {
  return new Promise((resolve, reject) => {
    const opts = {
      hostname: "discord.com",
      port: 443,
      path: "/api/v10" + apiPath,
      method,
      headers: {
        Authorization: "Bot " + token,
        "User-Agent": "DiscordBotPanel/1.1"
      }
    };
    if (bodyStr && method !== "GET" && method !== "DELETE") {
      opts.headers["Content-Type"] = "application/json";
      opts.headers["Content-Length"] = Buffer.byteLength(bodyStr);
    }
    const req = https.request(opts, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          statusCode: res.statusCode,
          body: text
        });
      });
    });
    req.on("error", reject);
    if (bodyStr && method !== "GET" && method !== "DELETE") req.write(bodyStr);
    req.end();
  });
}

async function proxyDiscord(token, method, apiPath, bodyStr, res) {
  const result = await callDiscord(token, method, apiPath, bodyStr);
  sendRawJson(res, result.statusCode === 204 ? 200 : result.statusCode, result.body || "{}");
}

function buildPresencePayload(p) {
  const activities = [];
  if (p.activityName) {
    const act = { name: p.activityName, type: p.activityType || 0 };
    if (act.type === 1 && p.streamUrl) act.url = p.streamUrl;
    activities.push(act);
  }
  return {
    since: null,
    activities,
    status: p.status || "online",
    afk: false
  };
}

function normalizeStreamUrl(url) {
  let u = String(url || "").trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  const ytShort = u.match(/^https?:\/\/youtu\.be\/([a-zA-Z0-9_-]+)/i);
  if (ytShort) u = "https://www.youtube.com/watch?v=" + ytShort[1];
  return u;
}

function isValidStreamUrl(url) {
  const u = normalizeStreamUrl(url);
  return /^https:\/\/(www\.|m\.)?(twitch\.tv|youtube\.com)\//i.test(u);
}

function pushBotEvent(bot, type, data) {
  bot.nextEventSeq += 1;
  bot.events.push({
    seq: bot.nextEventSeq,
    type,
    timestamp: new Date().toISOString(),
    data
  });
  if (bot.events.length > 120) bot.events.splice(0, bot.events.length - 120);
}

function voiceSummary(bot) {
  const v = bot.voice;
  return {
    supported: Boolean(Voice),
    connected: Boolean(v.connection),
    guildId: v.guildId || "",
    channelId: v.channelId || "",
    channelName: v.channelName || "",
    state: v.playerState || "idle",
    volume: v.volume,
    currentTrack: v.currentTrack ? { title: v.currentTrack.title, isFile: v.currentTrack.isFile } : null,
    queue: v.queue.map((t) => ({ title: t.title, isFile: t.isFile }))
  };
}

function botSummary(bot) {
  const token = bot.token || "";
  const preview = token.length > 8 ? "..." + token.slice(-6) : "***";
  return {
    id: bot.id,
    username: bot.username,
    discriminator: bot.discriminator,
    globalName: bot.globalName,
    avatar: bot.avatar,
    tokenPreview: preview,
    gatewayState: bot.gatewayState,
    lastError: bot.lastError || "",
    privilegedIntentsBlocked: bot.privilegedIntentsBlocked,
    guildCount: bot.guildCount,
    presence: bot.presence,
    autoReplies: bot.autoReplies,
    voice: voiceSummary(bot)
  };
}

function cleanupTrackFile(track) {
  if (track && track.isFile && track.source) {
    fs.unlink(track.source, () => {});
  }
}

function killFfmpeg(bot) {
  if (bot.voice.ffmpeg) {
    try { bot.voice.ffmpeg.kill("SIGKILL"); } catch (_) {}
    bot.voice.ffmpeg = null;
  }
}

function createGatewayAdapter(bot, guildId) {
  return (methods) => {
    bot.voiceAdapters.set(guildId, methods);
    return {
      sendPayload(data) {
        if (bot.ws && bot.ws.readyState === WebSocket.OPEN) {
          bot.ws.send(JSON.stringify(data));
          return true;
        }
        return false;
      },
      destroy() {
        bot.voiceAdapters.delete(guildId);
      }
    };
  };
}

function ensureAudioPlayer(bot) {
  if (!Voice) throw new Error("Voice dependencies not installed on this server.");
  if (bot.voice.player) return bot.voice.player;

  const player = Voice.createAudioPlayer({
    behaviors: { noSubscriber: Voice.NoSubscriberBehavior.Pause }
  });

  player.on(Voice.AudioPlayerStatus.Playing, () => {
    bot.voice.playerState = "playing";
  });
  player.on(Voice.AudioPlayerStatus.Paused, () => {
    bot.voice.playerState = "paused";
  });
  player.on(Voice.AudioPlayerStatus.Idle, () => {
    killFfmpeg(bot);
    cleanupTrackFile(bot.voice.currentTrack);
    bot.voice.currentTrack = null;
    bot.voice.resource = null;
    bot.voice.playerState = "idle";
    playNextInQueue(bot);
  });
  player.on("error", (err) => {
    bot.lastError = "Audio player error: " + err.message;
    killFfmpeg(bot);
    cleanupTrackFile(bot.voice.currentTrack);
    bot.voice.currentTrack = null;
    bot.voice.playerState = "idle";
    playNextInQueue(bot);
  });

  bot.voice.player = player;
  return player;
}

function isYouTubeUrl(url) {
  return /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\//i.test(url || "");
}

function extractYtDlpError(err, stderr) {
  if (err && (err.killed || err.signal === "SIGTERM")) {
    return "YouTube lookup timed out (35s). Try again or upload an MP3.";
  }
  const rawLines = String(stderr || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const warns = rawLines.filter((l) => /\bWARNING:/i.test(l)).slice(-2);
  const errLine = rawLines.find((l) => /\bERROR:/i.test(l));
  const picked = [];
  if (warns.length) picked.push(warns.join(" | "));
  if (errLine) picked.push(errLine);
  if (picked.length > 0) return picked.join(" | ").slice(0, 420);
  if (rawLines.length > 0) return rawLines.slice(-2).join(" | ").slice(0, 420);
  const msg = String((err && err.message) || "yt-dlp failed").trim();
  return msg.replace(/^Command failed:\s*yt-dlp[^\n]*\n?/i, "").trim().slice(0, 320) || "yt-dlp failed";
}

function execYtDlpJson(args) {
  return new Promise((resolve, reject) => {
    execFile(
      "yt-dlp",
      args,
      { timeout: 35000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(extractYtDlpError(err, stderr)));
          return;
        }
        try {
          const jsonLine = String(stdout || "")
            .trim()
            .split(/\r?\n/)
            .reverse()
            .find((l) => l.trim().startsWith("{"));
          const info = JSON.parse(jsonLine || String(stdout || "{}"));
          const streamUrl =
            info.url ||
            (Array.isArray(info.requested_downloads) && info.requested_downloads[0] && info.requested_downloads[0].url) ||
            (Array.isArray(info.requested_formats) && info.requested_formats[0] && info.requested_formats[0].url) ||
            "";
          if (!streamUrl) {
            reject(new Error("Could not extract playable audio stream from YouTube link."));
            return;
          }
          resolve({
            title: String(info.title || "YouTube Audio").slice(0, 120),
            streamUrl,
            httpHeaders: info.http_headers || null
          });
        } catch (parseErr) {
          reject(new Error("YouTube metadata parse failed: " + parseErr.message.slice(0, 140)));
        }
      }
    );
  });
}

async function resolveYouTubeStream(url) {
  const baseArgs = [
    "--no-playlist",
    "--js-runtimes", "deno:/usr/local/bin/deno",
    "--js-runtimes", "node:" + process.execPath,
    "-f", "bestaudio[ext=webm]/bestaudio[ext=m4a]/bestaudio/best",
    "--dump-single-json"
  ];
  try {
    return await execYtDlpJson([...baseArgs, url]);
  } catch (firstErr) {
    const m = firstErr.message || "";
    if (/not a bot|sign in|private video|unavailable|timed out/i.test(m)) {
      throw firstErr;
    }
    try {
      return await execYtDlpJson([
        "--force-ipv4",
        "--extractor-args", "youtube:player_client=tv,web_safari,mweb",
        ...baseArgs,
        url
      ]);
    } catch (secondErr) {
      throw new Error((secondErr.message || m).slice(0, 420));
    }
  }
}

async function playNextInQueue(bot) {
  if (!Voice || !bot.voice.connection) return;
  if (bot.voice.queue.length === 0) {
    bot.voice.playerState = "idle";
    return;
  }

  const track = bot.voice.queue.shift();
  bot.voice.currentTrack = track;
  bot.voice.playerState = "loading";
  killFfmpeg(bot);

  let inputSource = track.source;
  let inputHeaders = null;
  if (track.isYouTube) {
    try {
      const resolved = await resolveYouTubeStream(track.source);
      if (!bot.voice.connection || bot.voice.currentTrack !== track) return;
      track.title = resolved.title || track.title;
      inputSource = resolved.streamUrl;
      inputHeaders = resolved.httpHeaders || null;
    } catch (err) {
      bot.lastError = "YouTube stream error: " + err.message;
      bot.voice.currentTrack = null;
      bot.voice.playerState = "idle";
      playNextInQueue(bot);
      return;
    }
  }

  const isHttp = /^https?:\/\//i.test(inputSource);
  const args = [];
  if (isHttp) {
    args.push("-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5");
    if (inputHeaders && typeof inputHeaders === "object") {
      const hdrLines = Object.entries(inputHeaders)
        .filter(([k, v]) => k && v != null && !/[\r\n]/.test(String(k) + String(v)))
        .map(([k, v]) => `${k}: ${v}\r\n`)
        .join("");
      if (hdrLines) args.push("-headers", hdrLines);
    }
  }
  args.push(
    "-i", inputSource,
    "-analyzeduration", "0",
    "-loglevel", "error",
    "-af", "acompressor=threshold=-14dB:ratio=3:attack=5:release=50:makeup=4dB,volume=1.4",
    "-f", "s16le",
    "-ar", "48000",
    "-ac", "2",
    "pipe:1"
  );

  const ff = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
  bot.voice.ffmpeg = ff;
  ff.stderr.on("data", (d) => {
    const txt = d.toString("utf8").trim();
    if (txt) bot.lastError = "ffmpeg: " + txt.slice(0, 180);
  });

  const resource = Voice.createAudioResource(ff.stdout, {
    inputType: Voice.StreamType.Raw,
    inlineVolume: true
  });
  if (resource.volume) {
    resource.volume.setVolume(bot.voice.volume);
  }
  bot.voice.resource = resource;

  const player = ensureAudioPlayer(bot);
  bot.voice.connection.subscribe(player);
  player.play(resource);
  bot.voice.playerState = "playing";
}

function disconnectVoice(bot) {
  killFfmpeg(bot);
  cleanupTrackFile(bot.voice.currentTrack);
  bot.voice.queue.forEach(cleanupTrackFile);
  bot.voice.queue = [];
  bot.voice.currentTrack = null;
  bot.voice.resource = null;
  bot.voice.playerState = "idle";
  if (bot.voice.player) {
    try { bot.voice.player.stop(true); } catch (_) {}
  }
  if (bot.voice.connection) {
    try { bot.voice.connection.destroy(); } catch (_) {}
    bot.voice.connection = null;
  }
  bot.voice.guildId = "";
  bot.voice.channelId = "";
  bot.voice.channelName = "";
}

async function resolveVoiceTarget(bot, inputId, hintGuildId) {
  let targetGuildId = SNOWFLAKE_RE.test(hintGuildId || "") ? hintGuildId : "";
  let targetChannelId = SNOWFLAKE_RE.test(inputId || "") ? inputId : "";
  let targetName = targetChannelId;

  if (!targetChannelId) throw new Error("Valid Voice Channel ID or Server ID is required.");

  const chRes = await callDiscord(bot.token, "GET", `/channels/${targetChannelId}`);
  if (chRes.ok) {
    const chObj = JSON.parse(chRes.body || "{}");
    if (chObj.guild_id) targetGuildId = chObj.guild_id;
    if (chObj.name) targetName = chObj.name;
  } else {
    // Fallback: treat inputId as a Server (Guild) ID and pick its first voice channel
    const gChRes = await callDiscord(bot.token, "GET", `/guilds/${targetChannelId}/channels`);
    if (gChRes.ok) {
      const list = JSON.parse(gChRes.body || "[]");
      const vc = (Array.isArray(list) ? list : [])
        .filter((c) => c.type === 2 || c.type === 13)
        .sort((a, b) => (a.position || 0) - (b.position || 0))[0];
      if (!vc) throw new Error("No voice channel found in server " + targetChannelId);
      targetGuildId = targetChannelId;
      targetChannelId = vc.id;
      targetName = vc.name || vc.id;
    }
  }

  if (!SNOWFLAKE_RE.test(targetGuildId)) {
    throw new Error("Could not resolve server for channel " + targetChannelId);
  }
  return { guildId: targetGuildId, channelId: targetChannelId, channelName: targetName };
}

async function joinBotToVoice(bot, guildId, channelId, channelName, preResolvedTarget = null) {
  if (!Voice) throw new Error("Voice dependencies not installed on this server.");
  const waitStart = Date.now();
  while ((!bot.ws || bot.ws.readyState !== WebSocket.OPEN || bot.gatewayState === "connecting") && Date.now() - waitStart < 6000) {
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!bot.ws || bot.ws.readyState !== WebSocket.OPEN) {
    throw new Error("Bot Gateway is not connected yet.");
  }
  const target = preResolvedTarget || (await resolveVoiceTarget(bot, channelId, guildId));
  const finalName = channelName && channelName !== target.channelId ? channelName : target.channelName;

  disconnectVoice(bot);
  const stale = Voice.getVoiceConnection(target.guildId, bot.id);
  if (stale) {
    try { stale.destroy(); } catch (_) {}
  }

  const conn = Voice.joinVoiceChannel({
    channelId: target.channelId,
    guildId: target.guildId,
    adapterCreator: createGatewayAdapter(bot, target.guildId),
    group: bot.id,
    selfDeaf: true
  });
  conn.on("error", (err) => {
    bot.lastError = "Voice connection error: " + (err && err.message ? err.message : "unknown");
  });
  conn.on(Voice.VoiceConnectionStatus.Destroyed, () => {
    if (bot.voice.connection === conn) {
      bot.voice.connection = null;
      bot.voice.guildId = "";
      bot.voice.channelId = "";
      bot.voice.channelName = "";
      bot.voice.playerState = "idle";
    }
  });
  bot.voice.connection = conn;
  bot.voice.guildId = target.guildId;
  bot.voice.channelId = target.channelId;
  bot.voice.channelName = finalName;
  try {
    await Voice.entersState(conn, Voice.VoiceConnectionStatus.Ready, 20000);
  } catch (err) {
    disconnectVoice(bot);
    throw err;
  }
  return voiceSummary(bot);
}

function applyBotPresence(bot, body) {
  const status = ["online", "idle", "dnd", "invisible"].includes(body.status) ? body.status : "online";
  const activityType = Number(body.activityType || 0);
  const activityName = String(body.activityName || "").trim();
  let streamUrl = normalizeStreamUrl(body.streamUrl || "");
  if (activityType === 1 && !isValidStreamUrl(streamUrl)) {
    throw new Error("Streaming status requires a valid Twitch or YouTube URL (e.g. https://twitch.tv/name).");
  }
  if (activityType !== 1) streamUrl = "";
  bot.presence = { status, activityType, activityName, streamUrl };
  let sentLive = false;
  if (bot.ws && bot.ws.readyState === WebSocket.OPEN) {
    bot.ws.send(JSON.stringify({ op: 3, d: buildPresencePayload(bot.presence) }));
    sentLive = true;
  }
  return { sentLive, presence: bot.presence };
}

async function processAutoReply(bot, msg) {
  if (!msg || !msg.author || msg.author.bot || msg.author.id === bot.id) return;
  const content = (msg.content || "").trim();
  if (!content || !SNOWFLAKE_RE.test(msg.channel_id || "")) return;

  const matched = bot.autoReplies.find((r) => {
    if (!r.enabled) return false;
    const c = content.toLowerCase();
    const t = r.trigger.toLowerCase();
    if (r.matchType === "exact") return c === t;
    if (r.matchType === "contains") return c.includes(t);
    return c.startsWith(t);
  });
  if (!matched) return;

  const now = Date.now();
  const prev = bot.cooldowns.get(msg.channel_id) || 0;
  if (now - prev < 1500) return;
  bot.cooldowns.set(msg.channel_id, now);

  const payload = { content: matched.response };
  if (SNOWFLAKE_RE.test(msg.id || "")) {
    payload.message_reference = { message_id: msg.id };
  }
  await callDiscord(bot.token, "POST", `/channels/${msg.channel_id}/messages`, JSON.stringify(payload)).catch(() => {});
}

function startGateway(bot) {
  if (bot.stopped) return;
  bot.gatewayState = "connecting";
  const ws = new WebSocket("wss://gateway.discord.gg/?v=10&encoding=json");
  bot.ws = ws;
  let hbTimer = null;

  ws.on("message", (raw) => {
    let payload;
    try { payload = JSON.parse(raw.toString("utf8")); } catch (_) { return; }
    if (payload.s !== undefined && payload.s !== null) bot.lastSeq = payload.s;

    if (payload.op === 10) {
      const interval = (payload.d && payload.d.heartbeat_interval) || 41250;
      clearInterval(hbTimer);
      hbTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ op: 1, d: bot.lastSeq }));
        }
      }, interval);

      ws.send(JSON.stringify({
        op: 2,
        d: {
          token: bot.token,
          intents: bot.usePrivileged ? 37505 : 4737,
          properties: { os: "linux", browser: "DiscordBotPanel", device: "DiscordBotPanel" },
          presence: buildPresencePayload(bot.presence)
        }
      }));
    } else if (payload.op === 1) {
      ws.send(JSON.stringify({ op: 1, d: bot.lastSeq }));
    } else if (payload.op === 7 || payload.op === 9) {
      ws.close();
    } else if (payload.op === 0 && payload.d) {
      if (payload.t === "READY") {
        bot.gatewayState = "online";
        if (!bot.privilegedIntentsBlocked) bot.lastError = "";
        bot.guildCount = Array.isArray(payload.d.guilds) ? payload.d.guilds.length : 0;
        pushBotEvent(bot, "READY", { guildCount: bot.guildCount });
      } else if (payload.t === "MESSAGE_CREATE") {
        pushBotEvent(bot, "MESSAGE_CREATE", payload.d);
        processAutoReply(bot, payload.d);
      } else if (payload.t === "VOICE_STATE_UPDATE" && payload.d.guild_id) {
        const adapter = bot.voiceAdapters.get(payload.d.guild_id);
        if (adapter && (!payload.d.user_id || payload.d.user_id === bot.id)) {
          adapter.onVoiceStateUpdate(payload.d);
        }
      } else if (payload.t === "VOICE_SERVER_UPDATE" && payload.d.guild_id) {
        const adapter = bot.voiceAdapters.get(payload.d.guild_id);
        if (adapter) adapter.onVoiceServerUpdate(payload.d);
      }
    }
  });

  ws.on("close", (code) => {
    clearInterval(hbTimer);
    if (bot.stopped) {
      bot.gatewayState = "offline";
      return;
    }
    if (code === 4014 && bot.usePrivileged) {
      bot.usePrivileged = false;
      bot.privilegedIntentsBlocked = true;
      bot.lastError = "Message Content Intent is off in Discord Developer Portal; connected without privileged message content.";
    } else if (code === 4004) {
      bot.gatewayState = "error";
      bot.lastError = "Authentication failed (4004): invalid bot token.";
      return;
    }
    bot.gatewayState = "reconnecting";
    setTimeout(() => startGateway(bot), 3500);
  });

  ws.on("error", (err) => {
    bot.lastError = err.Message || err.message;
  });
}

function stopBot(bot) {
  if (!bot) return;
  bot.stopped = true;
  disconnectVoice(bot);
  if (bot.ws) {
    try { bot.ws.close(1000, "Disconnected"); } catch (_) {}
  }
}

function serveStatic(urlPath, res) {
  const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const full = path.resolve(WEB_ROOT, rel);
  if (!full.startsWith(WEB_ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const ext = path.extname(full).toLowerCase();
  res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
  fs.createReadStream(full).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, "http://localhost");
    const pathname = parsedUrl.pathname;

    if (!pathname.startsWith("/api/")) {
      serveStatic(pathname, res);
      return;
    }

    if (pathname === "/api/health" && req.method === "GET") {
      sendJson(res, 200, {
        ok: true,
        authRequired: Boolean(PANEL_PASSWORD),
        authenticated: isAuthorized(req),
        voiceSupported: Boolean(Voice),
        ytDlpVersion: ytDlpVersion || null,
        denoVersion: denoVersion || null,
        botCount: bots.size,
        time: new Date().toISOString()
      });
      return;
    }

    if (!isAuthorized(req)) {
      sendJson(res, 401, { error: "Unauthorized: valid panel password required." });
      return;
    }

    if (pathname === "/api/bots" && req.method === "GET") {
      sendJson(res, 200, { bots: Array.from(bots.values()).map(botSummary) });
      return;
    }

    if (pathname === "/api/bots/connect" && req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
      let token = String(body.token || "").trim();
      if (/^Bot\s+/i.test(token)) token = token.slice(4).trim();
      if (!token || /^Bearer\s+/i.test(token)) {
        sendJson(res, 400, { error: "Valid official Discord Bot Token is required." });
        return;
      }

      const me = await callDiscord(token, "GET", "/users/@me");
      if (!me.ok) {
        sendJson(res, me.statusCode === 401 ? 401 : 400, { error: "Discord token check failed (" + me.statusCode + ")" });
        return;
      }
      const userObj = JSON.parse(me.body || "{}");
      if (!userObj.bot) {
        sendJson(res, 403, { error: "Only official Discord Bot tokens are allowed (user tokens are blocked)." });
        return;
      }

      if (bots.has(userObj.id)) stopBot(bots.get(userObj.id));
      const bot = {
        id: userObj.id,
        username: userObj.username,
        discriminator: userObj.discriminator,
        globalName: userObj.global_name,
        avatar: userObj.avatar,
        token,
        gatewayState: "connecting",
        lastError: "",
        privilegedIntentsBlocked: false,
        usePrivileged: true,
        guildCount: 0,
        presence: { status: "online", activityType: 0, activityName: "Bot Web Panel", streamUrl: "" },
        autoReplies: [],
        events: [],
        nextEventSeq: 0,
        lastSeq: null,
        cooldowns: new Map(),
        voiceAdapters: new Map(),
        voice: {
          connection: null,
          player: null,
          resource: null,
          ffmpeg: null,
          guildId: "",
          channelId: "",
          channelName: "",
          playerState: "idle",
          volume: 1.5,
          currentTrack: null,
          queue: []
        },
        stopped: false,
        ws: null
      };
      bots.set(bot.id, bot);
      startGateway(bot);
      sendJson(res, 200, { ok: true, bot: botSummary(bot) });
      return;
    }

    if (pathname === "/api/bots/presence-all" && req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const allBots = Array.from(bots.values());
      const updated = [];
      for (const b of allBots) {
        const info = applyBotPresence(b, body);
        updated.push({ id: b.id, username: b.username, sentLive: info.sentLive });
      }
      sendJson(res, 200, { ok: true, updated });
      return;
    }

    if (pathname === "/api/bots/voice/join-all" && req.method === "POST") {
      if (!Voice) {
        sendJson(res, 501, { error: "Voice audio streaming is enabled in the Docker/cloud deployment." });
        return;
      }
      const body = JSON.parse((await readBody(req)) || "{}");
      const targetId = String(body.channelId || "").trim();
      const hintGuildId = String(body.guildId || "").trim();
      const channelName = String(body.channelName || "").trim();
      if (!SNOWFLAKE_RE.test(targetId)) {
        sendJson(res, 400, { error: "Enter a valid Voice Channel ID or Server ID." });
        return;
      }
      const allBots = Array.from(bots.values());
      let sharedTarget = null;
      for (const b of allBots) {
        try {
          sharedTarget = await resolveVoiceTarget(b, targetId, hintGuildId);
          break;
        } catch (_) {}
      }
      const results = await Promise.all(allBots.map(async (b, idx) => {
        if (idx > 0) await new Promise((r) => setTimeout(r, idx * 150));
        try {
          const v = await joinBotToVoice(b, hintGuildId, targetId, channelName, sharedTarget);
          return { id: b.id, username: b.username, ok: true, channelName: v.channelName };
        } catch (err) {
          return { id: b.id, username: b.username, ok: false, error: err.message };
        }
      }));
      sendJson(res, 200, { ok: true, results });
      return;
    }

    if (pathname === "/api/bots/voice/leave-all" && req.method === "POST") {
      for (const b of bots.values()) disconnectVoice(b);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === "/api/bots/voice/volume-all" && req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const vol = Math.max(0, Math.min(5, Number(body.volume != null ? body.volume : 1.5)));
      for (const b of bots.values()) {
        b.voice.volume = vol;
        if (b.voice.resource && b.voice.resource.volume) {
          b.voice.resource.volume.setVolume(vol);
        }
      }
      sendJson(res, 200, { ok: true, volume: vol });
      return;
    }

    const parts = pathname.replace(/^\/+|\/+$/g, "").split("/");
    if (parts.length < 3 || parts[0] !== "api" || parts[1] !== "bots") {
      sendJson(res, 404, { error: "Endpoint not found." });
      return;
    }
    const botId = parts[2];
    if (!SNOWFLAKE_RE.test(botId)) {
      sendJson(res, 400, { error: "Invalid bot ID." });
      return;
    }
    const bot = bots.get(botId);
    if (!bot) {
      sendJson(res, 404, { error: "Bot session is not connected." });
      return;
    }

    if (parts.length === 4 && parts[3] === "disconnect" && req.method === "POST") {
      stopBot(bot);
      bots.delete(botId);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (parts.length === 4 && parts[3] === "events" && req.method === "GET") {
      const since = Number(parsedUrl.searchParams.get("since") || "0");
      sendJson(res, 200, {
        bot: botSummary(bot),
        events: bot.events.filter((ev) => ev.seq > since)
      });
      return;
    }

    if (parts.length === 4 && parts[3] === "presence" && req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const resPresence = applyBotPresence(bot, body);
      sendJson(res, 200, { ok: true, sentLive: resPresence.sentLive, presence: resPresence.presence });
      return;
    }

    if (parts.length === 4 && parts[3] === "autoreplies" && req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const rules = Array.isArray(body.rules) ? body.rules : [];
      bot.autoReplies = rules
        .filter((r) => r && r.trigger && r.response)
        .map((r) => ({
          trigger: String(r.trigger).trim(),
          matchType: ["exact", "contains", "startsWith"].includes(r.matchType) ? r.matchType : "startsWith",
          response: String(r.response).trim(),
          enabled: r.enabled !== false
        }));
      sendJson(res, 200, { ok: true, rules: bot.autoReplies });
      return;
    }

    // Voice Channel Music Routes
    if (parts.length === 5 && parts[3] === "voice") {
      if (!Voice) {
        sendJson(res, 501, { error: "Voice audio streaming is enabled in the Docker/cloud deployment." });
        return;
      }
      const action = parts[4];
      if (action === "status" && req.method === "GET") {
        sendJson(res, 200, { voice: voiceSummary(bot) });
        return;
      }
      if (action === "join" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)) || "{}");
        const guildId = String(body.guildId || "");
        const channelId = String(body.channelId || "");
        const channelName = String(body.channelName || "");
        const voice = await joinBotToVoice(bot, guildId, channelId, channelName);
        sendJson(res, 200, { ok: true, voice });
        return;
      }
      if (action === "leave" && req.method === "POST") {
        disconnectVoice(bot);
        sendJson(res, 200, { ok: true, voice: voiceSummary(bot) });
        return;
      }
      if (action === "play" && req.method === "POST") {
        if (!bot.voice.connection) {
          sendJson(res, 400, { error: "Join a Voice Channel first." });
          return;
        }
        const body = JSON.parse((await readBody(req)) || "{}");
        const url = String(body.url || "").trim();
        const yt = isYouTubeUrl(url);
        const title = String(body.title || (yt ? "YouTube Audio..." : url)).trim().slice(0, 120);
        if (!/^https?:\/\//i.test(url)) {
          sendJson(res, 400, { error: "Provide a valid http/https YouTube or direct audio stream URL, or upload an audio file." });
          return;
        }
        bot.lastError = "";
        bot.voice.queue.push({ title, source: url, isFile: false, isYouTube: yt });
        if (!bot.voice.currentTrack) playNextInQueue(bot);
        sendJson(res, 200, { ok: true, voice: voiceSummary(bot) });
        return;
      }
      if (action === "upload" && req.method === "POST") {
        if (!bot.voice.connection) {
          sendJson(res, 400, { error: "Join a Voice Channel first." });
          return;
        }
        const rawBuf = await readBodyBuffer(req, MAX_UPLOAD_BYTES);
        if (!rawBuf.length) {
          sendJson(res, 400, { error: "Empty audio file." });
          return;
        }
        let decodedHeader = String(req.headers["x-file-name"] || "uploaded-audio.mp3");
        try { decodedHeader = decodeURIComponent(decodedHeader); } catch (_) {}
        const rawName = decodedHeader.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "uploaded-audio.mp3";
        const tmpFile = path.join(os.tmpdir(), `dbp_${bot.id}_${Date.now()}_${rawName}`);
        fs.writeFileSync(tmpFile, rawBuf);
        bot.lastError = "";
        bot.voice.queue.push({ title: decodedHeader.slice(0, 80), source: tmpFile, isFile: true, isYouTube: false });
        if (!bot.voice.currentTrack) playNextInQueue(bot);
        sendJson(res, 200, { ok: true, voice: voiceSummary(bot) });
        return;
      }
      if (action === "control" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)) || "{}");
        const cmd = String(body.action || "");
        const player = bot.voice.player;
        if (cmd === "pause" && player) player.pause();
        else if (cmd === "resume" && player) player.unpause();
        else if (cmd === "skip" && player) player.stop();
        else if (cmd === "stop") {
          bot.voice.queue.forEach(cleanupTrackFile);
          bot.voice.queue = [];
          if (player) player.stop(true);
        } else if (cmd === "volume") {
          const vol = Math.max(0, Math.min(5, Number(body.volume != null ? body.volume : 1.5)));
          bot.voice.volume = vol;
          if (bot.voice.resource && bot.voice.resource.volume) {
            bot.voice.resource.volume.setVolume(vol);
          }
        }
        sendJson(res, 200, { ok: true, voice: voiceSummary(bot) });
        return;
      }
    }

    if (parts.length === 4 && parts[3] === "guilds" && req.method === "GET") {
      await proxyDiscord(bot.token, "GET", "/users/@me/guilds?with_counts=true", null, res);
      return;
    }

    if (parts.length === 4 && parts[3] === "commands" && req.method === "GET") {
      await proxyDiscord(bot.token, "GET", `/applications/${bot.id}/commands`, null, res);
      return;
    }

    if (parts.length === 4 && parts[3] === "dm" && req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
      if (!SNOWFLAKE_RE.test(String(body.recipient_id || ""))) {
        sendJson(res, 400, { error: "Valid recipient_id snowflake is required." });
        return;
      }
      await proxyDiscord(bot.token, "POST", "/users/@me/channels", JSON.stringify({ recipient_id: body.recipient_id }), res);
      return;
    }

    if (parts.length === 6 && parts[3] === "guilds" && parts[5] == "channels" && req.method === "GET") {
      if (!SNOWFLAKE_RE.test(parts[4])) return sendJson(res, 400, { error: "Invalid guild ID." });
      await proxyDiscord(bot.token, "GET", `/guilds/${parts[4]}/channels`, null, res);
      return;
    }

    if (parts.length === 6 && parts[3] === "channels" && parts[5] === "messages") {
      if (!SNOWFLAKE_RE.test(parts[4])) return sendJson(res, 400, { error: "Invalid channel ID." });
      if (req.method === "GET") {
        await proxyDiscord(bot.token, "GET", `/channels/${parts[4]}/messages?limit=50`, null, res);
        return;
      }
      if (req.method === "POST") {
        await proxyDiscord(bot.token, "POST", `/channels/${parts[4]}/messages`, await readBody(req), res);
        return;
      }
    }

    if (parts.length === 7 && parts[3] === "channels" && parts[5] === "messages" && req.method === "DELETE") {
      if (!SNOWFLAKE_RE.test(parts[4]) || !SNOWFLAKE_RE.test(parts[6])) {
        return sendJson(res, 400, { error: "Invalid channel or message ID." });
      }
      await proxyDiscord(bot.token, "DELETE", `/channels/${parts[4]}/messages/${parts[6]}`, null, res);
      return;
    }

    sendJson(res, 404, { error: "Endpoint not found." });
  } catch (err) {
    sendJson(res, 500, { error: err.message || "Internal server error" });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Discord Bot Web Panel listening on http://${HOST}:${PORT} (Voice supported: ${Boolean(Voice)})`);
  if (RENDER_EXTERNAL_URL) {
    const healthUrl = RENDER_EXTERNAL_URL.replace(/\/+$/, "") + "/api/health";
    setInterval(() => {
      https.get(healthUrl, (r) => { r.resume(); }).on("error", () => {});
    }, 5 * 60 * 1000);
  }
});
