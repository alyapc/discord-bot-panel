"use strict";

const http = require("http");
const https = require("https");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const WebSocket = require("ws");

let Voice = null;
try {
  Voice = require("@discordjs/voice");
} catch (_) {
  Voice = null;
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

function isValidStreamUrl(url) {
  return /^https:\/\/(www\.)?(twitch\.tv|youtube\.com)\//i.test(url || "");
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

function playNextInQueue(bot) {
  if (!Voice || !bot.voice.connection) return;
  if (bot.voice.queue.length === 0) {
    bot.voice.playerState = "idle";
    return;
  }

  const track = bot.voice.queue.shift();
  bot.voice.currentTrack = track;
  killFfmpeg(bot);

  const isHttp = /^https?:\/\//i.test(track.source);
  const args = [];
  if (isHttp) {
    args.push("-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5");
  }
  args.push("-i", track.source, "-analyzeduration", "0", "-loglevel", "error", "-f", "s16le", "-ar", "48000", "-ac", "2", "pipe:1");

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
        if (adapter) adapter.onVoiceStateUpdate(payload.d);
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
          volume: 1.0,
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
      const status = ["online", "idle", "dnd", "invisible"].includes(body.status) ? body.status : "online";
      const activityType = Number(body.activityType || 0);
      const activityName = String(body.activityName || "").trim();
      const streamUrl = String(body.streamUrl || "").trim();
      if (activityType == 1 && !isValidStreamUrl(streamUrl)) {
        sendJson(res, 400, { error: "Streaming status requires a valid Twitch or YouTube URL." });
        return;
      }
      bot.presence = { status, activityType, activityName, streamUrl };
      let sentLive = false;
      if (bot.ws && bot.ws.readyState === WebSocket.OPEN) {
        bot.ws.send(JSON.stringify({ op: 3, d: buildPresencePayload(bot.presence) }));
        sentLive = true;
      }
      sendJson(res, 200, { ok: true, sentLive, presence: bot.presence });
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
        const channelName = String(body.channelName || channelId);
        if (!SNOWFLAKE_RE.test(guildId) || !SNOWFLAKE_RE.test(channelId)) {
          sendJson(res, 400, { error: "Valid guildId and channelId are required." });
          return;
        }
        if (bot.ws == null || bot.ws.readyState !== WebSocket.OPEN) {
          sendJson(res, 400, { error: "Bot Gateway is not connected yet." });
          return;
        }
        disconnectVoice(bot);
        const conn = Voice.joinVoiceChannel({
          channelId,
          guildId,
          adapterCreator: createGatewayAdapter(bot, guildId),
          selfDeaf: true
        });
        bot.voice.connection = conn;
        bot.voice.guildId = guildId;
        bot.voice.channelId = channelId;
        bot.voice.channelName = channelName;
        await Voice.entersState(conn, Voice.VoiceConnectionStatus.Ready, 15000);
        sendJson(res, 200, { ok: true, voice: voiceSummary(bot) });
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
        const title = String(body.title || url).trim().slice(0, 120);
        if (!/^https?:\/\//i.test(url)) {
          sendJson(res, 400, { error: "Provide a valid http/https direct audio stream URL (e.g. MP3/OGG/radio stream), or upload an audio file." });
          return;
        }
        bot.voice.queue.push({ title, source: url, isFile: false });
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
        const rawName = String(req.headers["x-file-name"] || "uploaded-audio.mp3").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
        const tmpFile = path.join(os.tmpdir(), `dbp_${bot.id}_${Date.now()}_${rawName}`);
        fs.writeFileSync(tmpFile, rawBuf);
        bot.voice.queue.push({ title: rawName, source: tmpFile, isFile: true });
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
          const vol = Math.max(0, Math.min(3, Number(body.volume != null ? body.volume : 1.0)));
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
