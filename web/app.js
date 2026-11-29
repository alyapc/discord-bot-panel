(function () {
  "use strict";

  const STORAGE_TOKENS = "discord_bot_panel_tokens_v1";
  const STORAGE_RULES = "discord_bot_panel_rules_v1";
  const STORAGE_PASS = "discord_bot_panel_pass_v1";
  const STORAGE_THEME = "discord_bot_panel_theme_v1";
  const PING_INTERVAL_SEC = 300; // 5 minutes keep-alive

  const state = {
    bots: [],
    activeBotId: null,
    guilds: [],
    activeGuildId: null,
    channels: [],
    activeChannel: null,
    messages: [],
    replyToMessage: null,
    embedMode: false,
    lastEventSeq: {},
    pingCountdown: PING_INTERVAL_SEC,
    panelKey: localStorage.getItem(STORAGE_PASS) || "",
    activeClipObjectUrl: "",
    activeClipSrc: "",
    voiceSupported: false,
    voiceChannels: []
  };

  const el = function (id) { return document.getElementById(id); };

  function showToast(msg) {
    const t = el("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(function () { t.classList.add("hidden"); }, 3200);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  async function api(path, options) {
    const opts = options || {};
    const headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    if (state.panelKey) headers["X-Panel-Key"] = state.panelKey;
    const res = await fetch(path, Object.assign({}, opts, { headers: headers }));
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { raw: text }; }
    if (res.status === 401 && path !== "/api/health") {
      el("authModal").classList.remove("hidden");
      throw new Error(data.error || "Panel password required");
    }
    if (!res.ok) {
      throw new Error(data.error || data.message || ("HTTP " + res.status));
    }
    return data;
  }

  function loadSavedTokens() {
    try {
      const arr = JSON.parse(localStorage.getItem(STORAGE_TOKENS) || "[]");
      return Array.isArray(arr) ? arr : [];
    } catch (_) { return []; }
  }

  function saveTokenEntry(botId, token) {
    const list = loadSavedTokens().filter(function (x) { return x && x.id !== botId && x.token !== token; });
    list.push({ id: botId, token: token });
    localStorage.setItem(STORAGE_TOKENS, JSON.stringify(list));
  }

  function removeSavedToken(botId) {
    const list = loadSavedTokens().filter(function (x) { return x && x.id !== botId; });
    localStorage.setItem(STORAGE_TOKENS, JSON.stringify(list));
  }

  function loadRulesMap() {
    try { return JSON.parse(localStorage.getItem(STORAGE_RULES) || "{}"); } catch (_) { return {}; }
  }

  function getBotRules(botId) {
    const map = loadRulesMap();
    return Array.isArray(map[botId]) ? map[botId] : [];
  }

  function saveBotRules(botId, rules) {
    const map = loadRulesMap();
    map[botId] = rules;
    localStorage.setItem(STORAGE_RULES, JSON.stringify(map));
  }

  function getActiveBot() {
    return state.bots.find(function (b) { return b.id === state.activeBotId; }) || null;
  }

  function botAvatarUrl(bot) {
    if (bot.avatar) {
      return "https://cdn.discordapp.com/avatars/" + bot.id + "/" + bot.avatar + ".png?size=128";
    }
    return "";
  }

  function applyTheme(theme) {
    const valid = ["solo", "jjk", "classic"].includes(theme) ? theme : "solo";
    document.documentElement.setAttribute("data-theme", valid);
    el("themeSelect").value = valid;
    localStorage.setItem(STORAGE_THEME, valid);
  }

  function startAuraParticles() {
    const canvas = el("auraCanvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const particles = [];
    const trailParticles = [];
    const clickRipples = [];
    const count = 42;
    function resize() {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    }
    resize();
    window.addEventListener("resize", resize);

    for (let i = 0; i < count; i++) {
      particles.push({
        x: Math.random() * canvas.width,
        y: Math.random() * canvas.height,
        r: 1.5 + Math.random() * 2.8,
        vy: -0.35 - Math.random() * 0.75,
        vx: (Math.random() - 0.5) * 0.35,
        alpha: 0.2 + Math.random() * 0.55
      });
    }

    window.addEventListener("mousemove", function (e) {
      const theme = document.documentElement.getAttribute("data-theme");
      if (theme === "classic") return;
      for (let i = 0; i < 2; i++) {
        trailParticles.push({
          x: e.clientX + (Math.random() - 0.5) * 8,
          y: e.clientY + (Math.random() - 0.5) * 8,
          vx: (Math.random() - 0.5) * 1.4,
          vy: (Math.random() - 0.5) * 1.4 - 0.4,
          r: 2.2 + Math.random() * 3.2,
          life: 1.0
        });
      }
      if (trailParticles.length > 90) trailParticles.splice(0, trailParticles.length - 90);
    });

    window.addEventListener("mousedown", function (e) {
      const theme = document.documentElement.getAttribute("data-theme");
      if (theme === "classic") return;
      clickRipples.push({ x: e.clientX, y: e.clientY, r: 4, life: 1.0 });
    });

    function tick() {
      const theme = document.documentElement.getAttribute("data-theme");
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (theme !== "classic") {
        const primary = theme === "jjk" ? "225, 29, 72" : "124, 58, 237";
        const secondary = theme === "jjk" ? "168, 85, 247" : "56, 189, 248";
        for (let i = 0; i < particles.length; i++) {
          const p = particles[i];
          p.x += p.vx;
          p.y += p.vy;
          if (p.y < -10) { p.y = canvas.height + 10; p.x = Math.random() * canvas.width; }
          if (p.x < 0 || p.x > canvas.width) p.vx *= -1;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(" + (i % 2 === 0 ? primary : secondary) + ", " + p.alpha + ")";
          ctx.fill();
        }
        for (let i = trailParticles.length - 1; i >= 0; i--) {
          const tp = trailParticles[i];
          tp.x += tp.vx;
          tp.y += tp.vy;
          tp.life -= 0.045;
          if (tp.life <= 0) { trailParticles.splice(i, 1); continue; }
          ctx.beginPath();
          ctx.arc(tp.x, tp.y, tp.r * tp.life, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(" + (i % 2 === 0 ? secondary : primary) + ", " + (tp.life * 0.85) + ")";
          ctx.fill();
        }
        for (let i = clickRipples.length - 1; i >= 0; i--) {
          const rp = clickRipples[i];
          rp.r += 2.8;
          rp.life -= 0.05;
          if (rp.life <= 0) { clickRipples.splice(i, 1); continue; }
          ctx.beginPath();
          ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
          ctx.strokeStyle = "rgba(" + secondary + ", " + rp.life + ")";
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);

    // Mouse parallax + gentle breathing motion on the anime background layer
    const bgLayer = el("animeBgLayer");
    if (bgLayer) {
      let targetX = 0;
      let targetY = 0;
      let curX = 0;
      let curY = 0;
      let phase = 0;
      window.addEventListener("mousemove", function (e) {
        const nx = (e.clientX / Math.max(1, window.innerWidth)) - 0.5;
        const ny = (e.clientY / Math.max(1, window.innerHeight)) - 0.5;
        targetX = -nx * 26;
        targetY = -ny * 18;
      });
      function animateBg() {
        phase += 0.015;
        curX += (targetX - curX) * 0.08;
        curY += (targetY - curY) * 0.08;
        const autoX = Math.sin(phase) * 6;
        const autoY = Math.cos(phase * 0.8) * 4;
        const zoom = 1.04 + Math.sin(phase * 0.5) * 0.015;
        bgLayer.style.transform = "translate3d(" + (curX + autoX).toFixed(2) + "px, " + (curY + autoY).toFixed(2) + "px, 0) scale(" + zoom.toFixed(4) + ")";
        requestAnimationFrame(animateBg);
      }
      requestAnimationFrame(animateBg);
    }
  }

  function toYouTubeEmbed(url) {
    const m = String(url || "").match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{6,})/);
    return m ? ("https://www.youtube.com/embed/" + m[1] + "?autoplay=1&loop=1&playlist=" + m[1]) : "";
  }

  function playClipSource(src, isLocalFile) {
    const clipPlayer = el("clipPlayer");
    const ytPlayer = el("ytPlayer");
    const placeholder = el("videoPlaceholder");
    const bgVideo = el("bgVideo");

    const ytEmbed = isLocalFile ? "" : toYouTubeEmbed(src);
    placeholder.classList.add("hidden");

    if (ytEmbed) {
      clipPlayer.pause();
      clipPlayer.classList.add("hidden");
      ytPlayer.src = ytEmbed;
      ytPlayer.classList.remove("hidden");
      state.activeClipSrc = "";
      bgVideo.classList.add("hidden");
      bgVideo.src = "";
    } else {
      ytPlayer.src = "";
      ytPlayer.classList.add("hidden");
      clipPlayer.classList.remove("hidden");
      clipPlayer.src = src;
      clipPlayer.play().catch(function () {});
      state.activeClipSrc = src;
      updateBgVideoState();
    }
  }

  function updateBgVideoState() {
    const bgVideo = el("bgVideo");
    const useBg = el("bgVideoToggle").checked && Boolean(state.activeClipSrc);
    if (useBg) {
      if (bgVideo.src !== state.activeClipSrc) bgVideo.src = state.activeClipSrc;
      bgVideo.classList.remove("hidden");
      bgVideo.play().catch(function () {});
    } else {
      bgVideo.pause();
      bgVideo.classList.add("hidden");
    }
  }

  function renderBotRail() {
    const rail = el("botRailList");
    rail.innerHTML = "";
    state.bots.forEach(function (bot) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "rail-bot" + (bot.id === state.activeBotId ? " active" : "");
      btn.title = bot.username + " (" + bot.gatewayState + ")";
      const av = botAvatarUrl(bot);
      if (av) {
        const img = document.createElement("img");
        img.src = av;
        img.alt = bot.username;
        btn.appendChild(img);
      } else {
        btn.textContent = (bot.username || "B").slice(0, 2).toUpperCase();
      }
      const dot = document.createElement("span");
      dot.className = "rail-status-dot " + (bot.gatewayState || "offline");
      btn.appendChild(dot);
      btn.addEventListener("click", function () { selectBot(bot.id); });
      rail.appendChild(btn);
    });
  }

  function renderActiveBotHeader() {
    const bot = getActiveBot();
    const pill = el("activeBotHeader");
    const disBtn = el("disconnectBotBtn");
    const warn = el("intentWarning");
    if (!bot) {
      el("botDisplayName").textContent = "Arise — No Bot";
      el("botStatusLine").textContent = "Add a Bot Token to start";
      pill.classList.add("hidden");
      disBtn.classList.add("hidden");
      warn.classList.add("hidden");
      return;
    }
    el("botDisplayName").textContent = bot.globalName || bot.username;
    el("botStatusLine").textContent = (bot.gatewayState || "offline").toUpperCase() + " • " + (bot.guildCount || 0) + " servers";
    pill.textContent = bot.username + " (" + bot.gatewayState + ")";
    pill.classList.remove("hidden");
    disBtn.classList.remove("hidden");
    warn.classList.toggle("hidden", !bot.privilegedIntentsBlocked);

    const p = bot.presence || {};
    el("presenceStatus").value = p.status || "online";
    el("activityType").value = String(p.activityType != null ? p.activityType : 0);
    el("activityName").value = p.activityName || "";
    el("streamUrl").value = p.streamUrl || "";
    toggleStreamUrlVisibility();
    renderVoiceStatus(bot.voice, bot.lastError);
  }

  function renderVoiceStatus(voice, lastError) {
    const banner = el("voiceSupportBanner");
    if (banner) banner.classList.toggle("hidden", state.voiceSupported);
    const errEl = el("vcErrorBanner");
    if (errEl) {
      if (lastError && /ffmpeg|youtube|audio|voice|gateway|channel|server|join|403|forbidden/i.test(lastError)) {
        errEl.textContent = lastError;
        errEl.classList.remove("hidden");
      } else {
        errEl.textContent = "";
        errEl.classList.add("hidden");
      }
    }
    const stEl = el("vcStatusText");
    const volSlider = el("vcVolumeInput");
    const volVal = el("vcVolumeVal");
    if (volSlider && volVal && document.activeElement !== volSlider) {
      const pct = voice && typeof voice.volume === "number" ? Math.round(voice.volume * 100) : Number(volSlider.value || 150);
      volSlider.value = String(pct);
      volVal.textContent = pct + "%";
    }
    const multiEl = el("vcMultiStatus");
    if (multiEl) {
      const inVc = state.bots.filter(function (b) { return b.voice && b.voice.connected; }).length;
      if (state.bots.length > 0) {
        multiEl.textContent = "Bots in VC: " + inVc + " / " + state.bots.length;
        multiEl.classList.remove("hidden");
      } else {
        multiEl.classList.add("hidden");
      }
    }
    const qList = el("vcQueueList");
    if (!stEl || !qList) return;
    if (!voice || !voice.connected) {
      stEl.textContent = "Not connected to a voice channel";
      qList.innerHTML = '<div class="muted small-text">Queue is empty.</div>';
      return;
    }
    stEl.textContent = "Connected: " + (voice.channelName || voice.channelId) + " • " + String(voice.state || "idle").toUpperCase();
    qList.innerHTML = "";
    if (voice.currentTrack) {
      const cur = document.createElement("div");
      cur.className = "rule-card";
      cur.innerHTML = '<strong>Now Playing</strong><span class="small-text">' + escapeHtml(voice.currentTrack.title) + '</span>';
      qList.appendChild(cur);
    }
    if (Array.isArray(voice.queue)) {
      voice.queue.forEach(function (t, i) {
        const item = document.createElement("div");
        item.className = "rule-card";
        item.innerHTML = '<span class="muted small-text">#' + (i + 1) + ' Up Next</span><span class="small-text">' + escapeHtml(t.title) + '</span>';
        qList.appendChild(item);
      });
    }
    if (!voice.currentTrack && (!voice.queue || voice.queue.length === 0)) {
      qList.innerHTML = '<div class="muted small-text">Connected — play an audio URL or upload a song.</div>';
    }
  }

  async function refreshBotsList() {
    const data = await api("/api/bots");
    state.bots = Array.isArray(data.bots) ? data.bots : [];
    if (!state.activeBotId && state.bots.length > 0) {
      await selectBot(state.bots[0].id);
    } else {
      renderBotRail();
      renderActiveBotHeader();
    }
  }

  async function connectBotToken(token, remember) {
    const res = await api("/api/bots/connect", {
      method: "POST",
      body: JSON.stringify({ token: token })
    });
    const bot = res.bot;
    if (remember) saveTokenEntry(bot.id, token);
    const savedRules = getBotRules(bot.id);
    if (savedRules.length > 0) {
      await api("/api/bots/" + bot.id + "/autoreplies", {
        method: "POST",
        body: JSON.stringify({ rules: savedRules })
      }).catch(function () {});
    }
    await refreshBotsList();
    await selectBot(bot.id);
    return bot;
  }

  async function selectBot(botId) {
    state.activeBotId = botId;
    state.activeGuildId = null;
    state.activeChannel = null;
    state.channels = [];
    state.messages = [];
    renderBotRail();
    renderActiveBotHeader();
    renderRules();
    el("commandsList").innerHTML = "";
    await loadGuilds();
  }

  async function loadGuilds() {
    const bot = getActiveBot();
    const gList = el("guildList");
    const cList = el("channelList");
    gList.innerHTML = "";
    cList.innerHTML = "";
    if (!bot) return;
    try {
      const guilds = await api("/api/bots/" + bot.id + "/guilds");
      state.guilds = Array.isArray(guilds) ? guilds : [];
      if (state.guilds.length === 0) {
        gList.innerHTML = '<div class="muted small-text">Bot is not in any server yet. Use Copy Invite.</div>';
        return;
      }
      state.guilds.forEach(function (g) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "nav-item" + (g.id === state.activeGuildId ? " active" : "");
        btn.textContent = g.name;
        btn.addEventListener("click", function () { selectGuild(g.id); });
        gList.appendChild(btn);
      });
      if (!state.activeGuildId) {
        await selectGuild(state.guilds[0].id);
      }
    } catch (err) {
      showToast("Guild load error: " + err.message);
    }
  }

  async function selectGuild(guildId) {
    state.activeGuildId = guildId;
    const buttons = el("guildList").querySelectorAll(".nav-item");
    state.guilds.forEach(function (g, i) {
      if (buttons[i]) buttons[i].classList.toggle("active", g.id === guildId);
    });
    await loadChannels(guildId);
  }

  async function loadChannels(guildId) {
    const bot = getActiveBot();
    const cList = el("channelList");
    cList.innerHTML = "";
    if (!bot) return;
    try {
      const all = await api("/api/bots/" + bot.id + "/guilds/" + guildId + "/channels");
      const textChannels = (Array.isArray(all) ? all : [])
        .filter(function (c) { return c.type === 0 || c.type === 5; })
        .sort(function (a, b) { return (a.position || 0) - (b.position || 0); });
      state.voiceChannels = (Array.isArray(all) ? all : [])
        .filter(function (c) { return c.type === 2 || c.type === 13; })
        .sort(function (a, b) { return (a.position || 0) - (b.position || 0); });
      const vcSel = el("voiceChannelSelect");
      const vcIn = el("vcIdInput");
      if (vcSel) {
        vcSel.innerHTML = "";
        if (state.voiceChannels.length === 0) {
          vcSel.innerHTML = '<option value="">No voice channels found</option>';
        } else {
          state.voiceChannels.forEach(function (vc) {
            const opt = document.createElement("option");
            opt.value = vc.id;
            opt.textContent = vc.name;
            vcSel.appendChild(opt);
          });
          if (vcIn && !vcIn.value) vcIn.value = state.voiceChannels[0].id;
        }
      }
      state.channels = textChannels;
      if (textChannels.length === 0) {
        cList.innerHTML = '<div class="muted small-text">No text channels visible</div>';
        return;
      }
      textChannels.forEach(function (ch) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "nav-item" + (state.activeChannel && state.activeChannel.id === ch.id ? " active" : "");
        btn.textContent = "# " + ch.name;
        btn.addEventListener("click", function () {
          selectChannel(ch);
          el("leftSidebar").classList.remove("open");
        });
        cList.appendChild(btn);
      });
      if (!state.activeChannel) {
        await selectChannel(textChannels[0]);
      }
    } catch (err) {
      showToast("Channels error: " + err.message);
    }
  }

  async function selectChannel(channel) {
    state.activeChannel = channel;
    state.replyToMessage = null;
    el("replyBar").classList.add("hidden");
    el("currentChannelTitle").textContent = (channel.isDm ? "@ " : "# ") + channel.name;
    el("currentChannelMeta").textContent = "Channel ID: " + channel.id;

    const buttons = el("channelList").querySelectorAll(".nav-item");
    state.channels.forEach(function (ch, i) {
      if (buttons[i]) buttons[i].classList.toggle("active", ch.id === channel.id);
    });
    await loadMessages();
  }

  async function loadMessages() {
    const bot = getActiveBot();
    const ch = state.activeChannel;
    if (!bot || !ch) return;
    try {
      const msgs = await api("/api/bots/" + bot.id + "/channels/" + ch.id + "/messages");
      state.messages = (Array.isArray(msgs) ? msgs : []).slice().reverse();
      renderMessages(true);
    } catch (err) {
      showToast("Messages error: " + err.message);
    }
  }

  function renderMessages(scrollToBottom) {
    const list = el("messageList");
    const bot = getActiveBot();
    list.innerHTML = "";
    if (!state.messages.length) {
      list.innerHTML = '<div class="empty-state anime-card"><p>No messages loaded (or Read Message History permission is missing).</p></div>';
      return;
    }
    state.messages.forEach(function (m) {
      const card = document.createElement("div");
      card.className = "msg-card";
      const author = m.author || {};
      const timeStr = m.timestamp ? new Date(m.timestamp).toLocaleTimeString() : "";
      let html = '<div class="msg-head"><div><span class="msg-author">' + escapeHtml(author.global_name || author.username || "Unknown") + '</span>';
      if (author.bot) html += '<span class="bot-tag">BOT</span>';
      html += '</div><span class="msg-time">' + escapeHtml(timeStr) + '</span></div>';
      if (m.content) {
        html += '<div class="msg-body">' + escapeHtml(m.content) + '</div>';
      }
      if (Array.isArray(m.embeds) && m.embeds.length > 0) {
        m.embeds.forEach(function (emb) {
          html += '<div class="msg-embed"><strong>' + escapeHtml(emb.title || "") + '</strong><div>' + escapeHtml(emb.description || "") + '</div></div>';
        });
      }
      if (Array.isArray(m.attachments) && m.attachments.length > 0) {
        html += '<div class="muted small-text">' + m.attachments.length + ' attachment(s)</div>';
      }
      card.innerHTML = html;

      const actions = document.createElement("div");
      actions.className = "msg-actions";
      const replyBtn = document.createElement("button");
      replyBtn.type = "button";
      replyBtn.className = "link-btn";
      replyBtn.textContent = "Reply";
      replyBtn.addEventListener("click", function () {
        state.replyToMessage = m;
        el("replyBarText").textContent = "Replying to " + (author.username || "user");
        el("replyBar").classList.remove("hidden");
        el("messageInput").focus();
      });
      actions.appendChild(replyBtn);

      if (bot && author.id === bot.id) {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "link-btn danger";
        delBtn.textContent = "Delete";
        delBtn.addEventListener("click", async function () {
          try {
            await api("/api/bots/" + bot.id + "/channels/" + state.activeChannel.id + "/messages/" + m.id, { method: "DELETE" });
            state.messages = state.messages.filter(function (x) { return x.id !== m.id; });
            renderMessages(false);
          } catch (err) { showToast("Delete failed: " + err.message); }
        });
        actions.appendChild(delBtn);
      }

      card.appendChild(actions);
      list.appendChild(card);
    });
    if (scrollToBottom) list.scrollTop = list.scrollHeight;
  }

  function toggleStreamUrlVisibility() {
    const isStream = el("activityType").value === "1";
    el("streamUrlGroup").classList.toggle("hidden", !isStream);
  }

  function renderRules() {
    const bot = getActiveBot();
    const list = el("rulesList");
    list.innerHTML = "";
    if (!bot) return;
    const rules = getBotRules(bot.id);
    if (!rules.length) {
      list.innerHTML = '<div class="muted small-text">No auto-reply rules yet.</div>';
      return;
    }
    rules.forEach(function (r, idx) {
      const card = document.createElement("div");
      card.className = "rule-card";
      card.innerHTML = '<div><strong>' + escapeHtml(r.trigger) + '</strong> <span class="muted small-text">(' + escapeHtml(r.matchType) + ')</span></div>'
        + '<div class="small-text">' + escapeHtml(r.response) + '</div>';
      const row = document.createElement("div");
      row.className = "msg-actions";
      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "link-btn";
      toggleBtn.textContent = r.enabled ? "Disable" : "Enable";
      toggleBtn.addEventListener("click", async function () {
        rules[idx].enabled = !rules[idx].enabled;
        saveBotRules(bot.id, rules);
        await syncRulesToServer(bot.id, rules);
        renderRules();
      });
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "link-btn danger";
      delBtn.textContent = "Remove";
      delBtn.addEventListener("click", async function () {
        rules.splice(idx, 1);
        saveBotRules(bot.id, rules);
        await syncRulesToServer(bot.id, rules);
        renderRules();
      });
      row.appendChild(toggleBtn);
      row.appendChild(delBtn);
      card.appendChild(row);
      list.appendChild(card);
    });
  }

  async function syncRulesToServer(botId, rules) {
    await api("/api/bots/" + botId + "/autoreplies", {
      method: "POST",
      body: JSON.stringify({ rules: rules })
    });
  }

  async function pollActiveBotEvents() {
    const bot = getActiveBot();
    if (!bot) return;
    const since = state.lastEventSeq[bot.id] || 0;
    try {
      const res = await api("/api/bots/" + bot.id + "/events?since=" + since);
      if (res.bot) {
        const idx = state.bots.findIndex(function (b) { return b.id === res.bot.id; });
        if (idx >= 0) state.bots[idx] = res.bot;
        renderBotRail();
        renderActiveBotHeader();
      }
      if (Array.isArray(res.events) && res.events.length > 0) {
        let addedMsg = false;
        res.events.forEach(function (ev) {
          state.lastEventSeq[bot.id] = Math.max(state.lastEventSeq[bot.id] || 0, ev.seq);
          if (ev.type === "MESSAGE_CREATE" && ev.data && state.activeChannel && ev.data.channel_id === state.activeChannel.id) {
            if (!state.messages.some(function (m) { return m.id === ev.data.id; })) {
              state.messages.push(ev.data);
              addedMsg = true;
            }
          }
        });
        if (addedMsg) renderMessages(true);
      }
    } catch (_) { }
  }

  function startKeepAliveTicker() {
    setInterval(async function () {
      state.pingCountdown--;
      if (state.pingCountdown <= 0) {
        state.pingCountdown = PING_INTERVAL_SEC;
        try { await api("/api/health"); } catch (_) { }
      }
      const mins = String(Math.floor(state.pingCountdown / 60)).padStart(2, "0");
      const secs = String(state.pingCountdown % 60).padStart(2, "0");
      el("keepAliveBadge").textContent = "Ping: " + mins + ":" + secs;
    }, 1000);
  }

  async function init() {
    applyTheme(localStorage.getItem(STORAGE_THEME) || "solo");
    startAuraParticles();

    el("themeSelect").addEventListener("change", function () {
      applyTheme(el("themeSelect").value);
    });

    el("videoFileInput").addEventListener("change", function () {
      const file = el("videoFileInput").files && el("videoFileInput").files[0];
      if (!file) return;
      if (state.activeClipObjectUrl) URL.revokeObjectURL(state.activeClipObjectUrl);
      state.activeClipObjectUrl = URL.createObjectURL(file);
      playClipSource(state.activeClipObjectUrl, true);
    });

    el("loadVideoUrlBtn").addEventListener("click", function () {
      const url = el("videoUrlInput").value.trim();
      if (!url) return;
      playClipSource(url, false);
    });

    el("bgVideoToggle").addEventListener("change", updateBgVideoState);

    el("openAddBotTopBtn").addEventListener("click", function () { el("addBotModal").classList.remove("hidden"); });
    el("openAddBotRailBtn").addEventListener("click", function () { el("addBotModal").classList.remove("hidden"); });
    el("closeAddBotBtn").addEventListener("click", function () { el("addBotModal").classList.add("hidden"); });
    el("cancelAddBotBtn").addEventListener("click", function () { el("addBotModal").classList.add("hidden"); });

    el("mobileMenuBtn").addEventListener("click", function () {
      el("leftSidebar").classList.toggle("open");
      el("controlsPanel").classList.remove("open");
    });
    el("toggleControlsBtn").addEventListener("click", function () {
      el("controlsPanel").classList.toggle("open");
      el("leftSidebar").classList.remove("open");
    });
    el("closeControlsBtn").addEventListener("click", function () {
      el("controlsPanel").classList.remove("open");
    });

    document.querySelectorAll(".tab-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        document.querySelectorAll(".tab-btn").forEach(function (b) { b.classList.remove("active"); });
        document.querySelectorAll(".tab-body").forEach(function (t) { t.classList.remove("active"); });
        btn.classList.add("active");
        el(btn.getAttribute("data-tab")).classList.add("active");
      });
    });

    el("activityType").addEventListener("change", toggleStreamUrlVisibility);

    el("authForm").addEventListener("submit", async function (e) {
      e.preventDefault();
      state.panelKey = el("authPasswordInput").value;
      try {
        const h = await api("/api/health");
        if (h.authRequired && !h.authenticated) {
          el("authError").textContent = "Wrong password";
          el("authError").classList.remove("hidden");
          return;
        }
        localStorage.setItem(STORAGE_PASS, state.panelKey);
        el("authModal").classList.add("hidden");
        await bootSession();
      } catch (err) {
        el("authError").textContent = err.message;
        el("authError").classList.remove("hidden");
      }
    });

    el("addBotForm").addEventListener("submit", async function (e) {
      e.preventDefault();
      const errEl = el("addBotError");
      errEl.classList.add("hidden");
      const btn = el("connectBotSubmit");
      btn.disabled = true;
      btn.textContent = "Connecting...";
      try {
        const token = el("botTokenInput").value.trim();
        const remember = el("rememberTokenChk").checked;
        await connectBotToken(token, remember);
        el("botTokenInput").value = "";
        el("addBotModal").classList.add("hidden");
        showToast("Bot connected!");
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      } finally {
        btn.disabled = false;
        btn.textContent = "Add & Connect Bot";
      }
    });

    el("disconnectBotBtn").addEventListener("click", async function () {
      const bot = getActiveBot();
      if (!bot) return;
      try {
        await api("/api/bots/" + bot.id + "/disconnect", { method: "POST" });
        removeSavedToken(bot.id);
        state.activeBotId = null;
        await refreshBotsList();
        showToast("Bot disconnected & removed.");
      } catch (err) { showToast(err.message); }
    });

    el("refreshGuildsBtn").addEventListener("click", loadGuilds);
    el("refreshMsgsBtn").addEventListener("click", loadMessages);

    el("copyInviteBtn").addEventListener("click", function () {
      const bot = getActiveBot();
      if (!bot) return showToast("Select a bot first.");
      const invite = "https://discord.com/oauth2/authorize?client_id=" + bot.id + "&scope=bot%20applications.commands&permissions=8";
      navigator.clipboard.writeText(invite).then(function () {
        showToast("Bot invite link copied!");
      }).catch(function () {
        prompt("Copy Bot Invite URL:", invite);
      });
    });

    el("openDmBtn").addEventListener("click", async function () {
      const bot = getActiveBot();
      if (!bot) return showToast("Connect a bot first.");
      const userId = el("dmUserIdInput").value.trim();
      if (!/^\d{15,22}$/.test(userId)) return showToast("Enter a valid Discord User ID.");
      try {
        const dmChannel = await api("/api/bots/" + bot.id + "/dm", {
          method: "POST",
          body: JSON.stringify({ recipient_id: userId })
        });
        await selectChannel({ id: dmChannel.id, name: "DM " + userId, isDm: true });
        el("leftSidebar").classList.remove("open");
      } catch (err) { showToast("DM error: " + err.message); }
    });

    el("toggleEmbedBtn").addEventListener("click", function () {
      state.embedMode = !state.embedMode;
      el("embedEditor").classList.toggle("hidden", !state.embedMode);
    });

    el("cancelReplyBtn").addEventListener("click", function () {
      state.replyToMessage = null;
      el("replyBar").classList.add("hidden");
    });

    el("composerForm").addEventListener("submit", async function (e) {
      e.preventDefault();
      const bot = getActiveBot();
      const ch = state.activeChannel;
      if (!bot || !ch) return showToast("Pick a bot and channel first.");

      const text = el("messageInput").value.trim();
      const payload = {};
      if (text) payload.content = text;
      if (state.replyToMessage) {
        payload.message_reference = { message_id: state.replyToMessage.id };
      }
      if (state.embedMode) {
        const title = el("embedTitleInput").value.trim();
        const desc = el("embedDescInput").value.trim();
        const footer = el("embedFooterInput").value.trim();
        const hex = el("embedColorInput").value.replace("#", "");
        if (title || desc) {
          const emb = { title: title || undefined, description: desc || undefined, color: parseInt(hex, 16) };
          if (footer) emb.footer = { text: footer };
          payload.embeds = [emb];
        }
      }
      if (!payload.content && !payload.embeds) return;

      try {
        await api("/api/bots/" + bot.id + "/channels/" + ch.id + "/messages", {
          method: "POST",
          body: JSON.stringify(payload)
        });
        el("messageInput").value = "";
        el("embedTitleInput").value = "";
        el("embedDescInput").value = "";
        el("embedFooterInput").value = "";
        state.replyToMessage = null;
        el("replyBar").classList.add("hidden");
        await loadMessages();
      } catch (err) { showToast("Send failed: " + err.message); }
    });

    el("presenceForm").addEventListener("submit", async function (e) {
      e.preventDefault();
      const bot = getActiveBot();
      if (!bot) return showToast("Connect a bot first.");
      const msgEl = el("presenceMsg");
      msgEl.classList.add("hidden");
      try {
        await api("/api/bots/" + bot.id + "/presence", {
          method: "POST",
          body: JSON.stringify({
            status: el("presenceStatus").value,
            activityType: Number(el("activityType").value),
            activityName: el("activityName").value.trim(),
            streamUrl: el("streamUrl").value.trim()
          })
        });
        msgEl.textContent = "Bot status updated live!";
        msgEl.classList.remove("hidden");
      } catch (err) { showToast("Status error: " + err.message); }
    });

    el("applyAllPresenceBtn").addEventListener("click", async function () {
      if (state.bots.length === 0) return showToast("Connect at least one bot first.");
      const msgEl = el("presenceMsg");
      msgEl.classList.add("hidden");
      try {
        const res = await api("/api/bots/presence-all", {
          method: "POST",
          body: JSON.stringify({
            status: el("presenceStatus").value,
            activityType: Number(el("activityType").value),
            activityName: el("activityName").value.trim(),
            streamUrl: el("streamUrl").value.trim()
          })
        });
        const count = Array.isArray(res.updated) ? res.updated.length : 0;
        msgEl.textContent = "Status applied to all " + count + " bot(s)!";
        msgEl.classList.remove("hidden");
      } catch (err) { showToast("All-bots status error: " + err.message); }
    });

    el("addRuleForm").addEventListener("submit", async function (e) {
      e.preventDefault();
      const bot = getActiveBot();
      if (!bot) return showToast("Connect a bot first.");
      const rules = getBotRules(bot.id);
      rules.push({
        trigger: el("ruleTriggerInput").value.trim(),
        matchType: el("ruleMatchSelect").value,
        response: el("ruleResponseInput").value.trim(),
        enabled: true
      });
      saveBotRules(bot.id, rules);
      await syncRulesToServer(bot.id, rules);
      el("ruleTriggerInput").value = "";
      el("ruleResponseInput").value = "";
      renderRules();
      showToast("Auto-reply rule saved!");
    });

    el("loadCommandsBtn").addEventListener("click", async function () {
      const bot = getActiveBot();
      const box = el("commandsList");
      if (!bot) return showToast("Connect a bot first.");
      box.innerHTML = '<div class="muted small-text">Loading...</div>';
      try {
        const cmds = await api("/api/bots/" + bot.id + "/commands");
        box.innerHTML = "";
        if (!Array.isArray(cmds) || cmds.length === 0) {
          box.innerHTML = '<div class="muted small-text">No global slash commands registered.</div>';
          return;
        }
        cmds.forEach(function (c) {
          const card = document.createElement("div");
          card.className = "rule-card";
          card.innerHTML = '<strong>/' + escapeHtml(c.name) + '</strong><span class="muted small-text">' + escapeHtml(c.description || "") + '</span>';
          box.appendChild(card);
        });
      } catch (err) { box.innerHTML = '<div class="error-text">' + escapeHtml(err.message) + '</div>'; }
    });

    if (el("voiceChannelSelect")) {
      el("voiceChannelSelect").addEventListener("change", function () {
        if (el("vcIdInput") && el("voiceChannelSelect").value) {
          el("vcIdInput").value = el("voiceChannelSelect").value;
        }
      });
    }

    el("joinVcBtn").addEventListener("click", async function () {
      const bot = getActiveBot();
      const vcSel = el("voiceChannelSelect");
      const vcId = (el("vcIdInput") ? el("vcIdInput").value.trim() : "") || (vcSel ? vcSel.value : "");
      if (!bot || !vcId) return showToast("Select a bot & enter Voice Channel / Server ID.");
      const chName = vcSel && vcSel.value === vcId && vcSel.options[vcSel.selectedIndex]
        ? vcSel.options[vcSel.selectedIndex].textContent
        : vcId;
      try {
        const res = await api("/api/bots/" + bot.id + "/voice/join", {
          method: "POST",
          body: JSON.stringify({ guildId: state.activeGuildId || "", channelId: vcId, channelName: chName })
        });
        await refreshBotsList();
        renderVoiceStatus(res.voice, "");
        showToast("Joined Voice Channel: " + (res.voice && res.voice.channelName ? res.voice.channelName : chName));
      } catch (err) { showToast("VC Join error: " + err.message); }
    });

    el("leaveVcBtn").addEventListener("click", async function () {
      const bot = getActiveBot();
      if (!bot) return;
      try {
        const res = await api("/api/bots/" + bot.id + "/voice/leave", { method: "POST" });
        await refreshBotsList();
        renderVoiceStatus(res.voice, "");
        showToast("Left Voice Channel.");
      } catch (err) { showToast(err.message); }
    });

    if (el("joinAllVcBtn")) {
      el("joinAllVcBtn").addEventListener("click", async function () {
        if (!state.bots.length) return showToast("Add at least one bot first.");
        const vcSel = el("voiceChannelSelect");
        const vcId = (el("vcIdInput") ? el("vcIdInput").value.trim() : "") || (vcSel ? vcSel.value : "");
        if (!vcId) return showToast("Paste a Voice Channel ID or Server ID.");
        const chName = vcSel && vcSel.value === vcId && vcSel.options[vcSel.selectedIndex]
          ? vcSel.options[vcSel.selectedIndex].textContent
          : vcId;
        const btn = el("joinAllVcBtn");
        btn.disabled = true;
        btn.textContent = "Joining...";
        try {
          const res = await api("/api/bots/voice/join-all", {
            method: "POST",
            body: JSON.stringify({ guildId: state.activeGuildId || "", channelId: vcId, channelName: chName })
          });
          await refreshBotsList();
          const results = Array.isArray(res.results) ? res.results : [];
          const okCount = results.filter(function (r) { return r.ok; }).length;
          const failList = results.filter(function (r) { return !r.ok; });
          const failSummary = failList.slice(0, 3).map(function (r) { return r.username + ": " + r.error; }).join(" | ");
          const errBannerMsg = failList.length > 0 ? "Voice join issue (" + failList.length + "): " + failSummary : "";
          const active = getActiveBot();
          renderVoiceStatus(active ? active.voice : null, errBannerMsg);
          if (failList.length > 0 && okCount === 0) {
            showToast("Join All failed: " + (failList[0].error || "Check VC ID / bot server invite"));
          } else {
            showToast("Joined " + okCount + " / " + results.length + " bots to VC!");
          }
        } catch (err) { showToast("Join All error: " + err.message); }
        finally {
          btn.disabled = false;
          btn.textContent = "Join All Bots";
        }
      });
    }

    if (el("leaveAllVcBtn")) {
      el("leaveAllVcBtn").addEventListener("click", async function () {
        if (!state.bots.length) return;
        try {
          await api("/api/bots/voice/leave-all", { method: "POST" });
          await refreshBotsList();
          renderVoiceStatus(null, "");
          showToast("All bots left Voice Channel.");
        } catch (err) { showToast(err.message); }
      });
    }

    el("playSongUrlBtn").addEventListener("click", async function () {
      const bot = getActiveBot();
      const url = el("songUrlInput").value.trim();
      if (!bot || !url) return showToast("Select a connected bot and enter an audio URL.");
      const isYt = /youtu(\.be|be\.com)/i.test(url);
      try {
        const res = await api("/api/bots/" + bot.id + "/voice/play", {
          method: "POST",
          body: JSON.stringify({ url: url, title: isYt ? "Loading YouTube audio..." : (url.split("/").pop() || url) })
        });
        el("songUrlInput").value = "";
        renderVoiceStatus(res.voice, "");
        showToast("Added to VC queue!");
      } catch (err) { showToast("Play error: " + err.message); }
    });

    el("songFileInput").addEventListener("change", async function () {
      const bot = getActiveBot();
      const file = el("songFileInput").files && el("songFileInput").files[0];
      if (!bot || !file) return;
      try {
        const headers = { "X-File-Name": encodeURIComponent(file.name) };
        if (state.panelKey) headers["X-Panel-Key"] = state.panelKey;
        const resp = await fetch("/api/bots/" + bot.id + "/voice/upload", {
          method: "POST",
          headers: headers,
          body: file
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Upload failed");
        el("songFileInput").value = "";
        renderVoiceStatus(data.voice);
        showToast("Uploaded & playing: " + file.name);
      } catch (err) { showToast("Upload error: " + err.message); }
    });

    [["vcPauseBtn", "pause"], ["vcResumeBtn", "resume"], ["vcSkipBtn", "skip"], ["vcStopBtn", "stop"]].forEach(function (pair) {
      el(pair[0]).addEventListener("click", async function () {
        const bot = getActiveBot();
        if (!bot) return;
        try {
          const res = await api("/api/bots/" + bot.id + "/voice/control", {
            method: "POST",
            body: JSON.stringify({ action: pair[1] })
          });
          renderVoiceStatus(res.voice);
        } catch (err) { showToast(err.message); }
      });
    });

    let volTimer = null;
    async function pushVolumeAll(pct) {
      const vol = Math.max(0, Math.min(5, Number(pct) / 100));
      try {
        if (state.bots.length > 0) {
          await api("/api/bots/voice/volume-all", {
            method: "POST",
            body: JSON.stringify({ volume: vol })
          });
        }
      } catch (_) { }
    }
    el("vcVolumeInput").addEventListener("input", function () {
      const pct = el("vcVolumeInput").value;
      el("vcVolumeVal").textContent = pct + "%";
      clearTimeout(volTimer);
      volTimer = setTimeout(function () { pushVolumeAll(pct); }, 100);
    });
    el("vcVolumeInput").addEventListener("change", function () {
      clearTimeout(volTimer);
      pushVolumeAll(el("vcVolumeInput").value);
    });

    try {
      const health = await api("/api/health");
      state.voiceSupported = Boolean(health.voiceSupported);
      renderVoiceStatus(null);
      if (health.authRequired && !health.authenticated) {
        el("authModal").classList.remove("hidden");
        return;
      }
      await bootSession();
    } catch (err) {
      showToast("Server check error: " + err.message);
    }
  }

  async function bootSession() {
    await refreshBotsList();
    const saved = loadSavedTokens();
    for (let i = 0; i < saved.length; i++) {
      const entry = saved[i];
      if (!entry || !entry.token) continue;
      if (!state.bots.some(function (b) { return b.id === entry.id; })) {
        try { await connectBotToken(entry.token, true); } catch (_) { }
      }
    }
    setInterval(pollActiveBotEvents, 1600);
    startKeepAliveTicker();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
