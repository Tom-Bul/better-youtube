/* global BYT, BYT_FILTER, browser */
// Finds the video cards on the page (home feed, "up next", search, channel
// pages) and scores them in two phases:
//  1. instantly: saved scores, the channel's record, and the quick pass
//     (rules and a word model), for every card on the page;
//  2. then the local AI model, for videos near the screen that have no
//     final score yet. Its score replaces any quick one.
// Cards below the chosen strictness are hidden or blurred.

(function () {
  const CARD = [
    "ytd-rich-item-renderer",
    "ytd-video-renderer",
    "ytd-compact-video-renderer",
    "ytd-grid-video-renderer",
    "yt-lockup-view-model",
  ].join(",");

  let settings = BYT.withDefaults({});
  const verdicts = new Map(); // videoId -> { score, quick? }
  const lookedUp = new Set(); // videos phase 1 has answered for
  const toLookUp = new Map(); // videoId -> card info, waiting for phase 1
  const lookingUp = new Set(); // asked, answer not back yet
  let lookupTimer = null;
  let pending = new Map(); // videoId -> { id, title, channel }
  let timer = null;
  let pausedUntil = 0; // after an error, wait before asking the model again

  function text(el) {
    return el ? (el.getAttribute("title") || el.textContent || "").trim() : "";
  }

  // Extra facts from the card: length, views and age, badges like LIVE,
  // and the description snippet that search results show.
  function readDetails(card, channel) {
    const texts = (sel) =>
      [...card.querySelectorAll(sel)].map((el) => (el.textContent || "").trim()).filter(Boolean);
    const badges = texts('[class*="BadgeShapeText"], [class*="badge-shape__text"], ytd-thumbnail-overlay-time-status-renderer');
    const duration = badges.find((t) => /^\d{1,2}(:\d{2}){1,2}$/.test(t)) || "";
    const flags = [...new Set(badges.filter((t) => /^(LIVE|SHORTS|UPCOMING|PREMIERE|NEW)$/i.test(t)))];
    const meta = [
      ...texts("ytd-video-meta-block .inline-metadata-item, #metadata-line span"),
      ...texts('[class*="MetadataViewModelMetadataText"], .yt-content-metadata-view-model__metadata-text'),
    ]
      .filter((t, i, all) => t !== channel && t !== "•" && all.indexOf(t) === i)
      .map((t) => (/^[\d.,]+\s*[KMB]?$/i.test(t) ? `${t} views` : t));
    const description =
      texts(".metadata-snippet-text, #description-text, [class*=\"DescriptionSnippet\"]")[0] || "";
    return {
      duration,
      meta: [...flags, ...meta].join(", ").slice(0, 80),
      description: description.replace(/\s+/g, " ").slice(0, 160),
    };
  }

  // Views ("1.2M views", "4M") and ages ("3 days ago") sit in the same
  // metadata rows as the channel name, so they must not be taken for it.
  const NOT_CHANNEL = /^([\d.,]+\s*[KMB]?(\s*(views?|watching))?|.*\bago|streamed.*|no views)$/i;

  function pageChannel() {
    const m = location.pathname.match(/^\/(@[^/]+)/);
    if (!m) return "";
    return (
      text(document.querySelector("yt-page-header-renderer h1, #channel-name #text, ytd-channel-name#channel-name #text")) ||
      decodeURIComponent(m[1])
    );
  }

  function readChannel(card) {
    const candidates = [
      card.querySelector("ytd-channel-name #text, ytd-channel-name a"),
      card.querySelector('a[href^="/@"]'),
      ...card.querySelectorAll('.yt-content-metadata-view-model__metadata-text, [class*="MetadataText"], [class*="metadata-text"]'),
    ];
    for (const el of candidates) {
      const t = text(el);
      if (t && t !== "•" && !NOT_CHANNEL.test(t)) return t;
    }
    return pageChannel(); // channel pages leave the name off each card
  }

  function readCard(card) {
    const link = card.querySelector('a[href*="/watch?v="]');
    if (!link) return null; // ads, playlists, mixes
    let id;
    try {
      id = new URL(link.href, location.origin).searchParams.get("v");
    } catch (e) {
      return null;
    }
    if (!id) return null;
    const title =
      text(card.querySelector("#video-title")) ||
      text(card.querySelector("h3 a, h3")) ||
      text(card.querySelector("a[title]"));
    const channel = readChannel(card);
    if (!title) return null;
    return { id, title, channel, ...readDetails(card, channel) };
  }

  function apply(card, id) {
    if (!settings.aiFilter) {
      delete card.dataset.bytVerdict;
      return;
    }
    const v = verdicts.get(id);
    if (!v) {
      // Not scored yet: leave it untouched until the model answers.
      delete card.dataset.bytVerdict;
      return;
    }
    card.dataset.bytScore = String(v.score);
    renderBadge(card, v);
    if (card.dataset.bytVerdict === "revealed" && card.dataset.bytId === id) return;
    const junk = BYT_FILTER.shouldHide(v, settings.strictness);
    card.dataset.bytVerdict = junk ? "junk" : "keep";
    card.dataset.bytReason = junk ? `Filtered (${v.score}/10), click to show` : "";
  }

  // Score badge with two buttons to correct the AI. Corrections override
  // the score straight away and are saved for tuning (see the log page).
  function renderBadge(card, v) {
    let badge = card.querySelector(":scope > .byt-badge");
    if (!badge) {
      badge = document.createElement("div");
      badge.className = "byt-badge";
      const label = document.createElement("span");
      const up = document.createElement("button");
      up.type = "button";
      up.dataset.vote = "good";
      up.title = "Worth watching: keep videos like this";
      up.textContent = "👍";
      const down = document.createElement("button");
      down.type = "button";
      down.dataset.vote = "junk";
      down.title = "Junk: filter videos like this";
      down.textContent = "👎";
      badge.append(label, up, down);
      card.append(badge);
    }
    badge.firstChild.textContent = v.music && !v.user
      ? "🎵 music"
      : v.user
      ? `you: ${v.user === "good" ? "keep" : "junk"}`
      : v.quick === "rule"
      ? `${v.score}/10 · ${v.reason}`
      : v.quick
      ? `~${v.score}/10 quick`
      : `${v.score}/10${v.rule ? ` · ${v.rule}` : v.fromChannel ? " (channel)" : ""}`;
    badge.dataset.quick = v.quick ? "1" : "";
    badge.dataset.user = v.user || "";
  }

  document.addEventListener(
    "click",
    async (e) => {
      const button = e.target.closest && e.target.closest(".byt-badge button");
      if (!button) return;
      e.preventDefault();
      e.stopPropagation();
      const card = button.closest("[data-byt-id]");
      if (!card) return;
      const video = {
        id: card.dataset.bytId,
        title: card.dataset.bytTitle || "",
        channel: card.dataset.bytChannel || "",
      };
      const previous = verdicts.get(video.id);
      const answer = await browser.runtime.sendMessage({
        type: "feedback",
        video,
        vote: button.dataset.vote,
        aiScore: previous ? previous.aiScore ?? previous.score : null,
      });
      if (answer && answer.verdict) {
        verdicts.set(video.id, answer.verdict);
        if (card.dataset.bytVerdict === "revealed") delete card.dataset.bytVerdict;
        refresh();
      }
    },
    true
  );

  function nearViewport(el) {
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return false; // hidden, e.g. inactive tab panels
    return r.bottom > -200 && r.top < window.innerHeight * 2;
  }

  function scan() {
    // Background tabs wait: the model's time goes to the tab you're looking at.
    if (!settings.aiFilter || document.hidden) return;
    for (const card of document.querySelectorAll(CARD)) {
      // A lockup inside a rich item is the same video: handle the outer one.
      if (card.parentElement && card.parentElement.closest(CARD)) continue;
      const info = readCard(card);
      if (!info) continue;
      // YouTube reuses card elements, so re-check when the video changes.
      if (card.dataset.bytId !== info.id) {
        card.dataset.bytId = info.id;
        card.dataset.bytTitle = info.title;
        card.dataset.bytChannel = info.channel;
        if (card.dataset.bytVerdict === "revealed") delete card.dataset.bytVerdict;
      }
      apply(card, info.id);
      if (!lookedUp.has(info.id)) {
        if (!lookingUp.has(info.id)) toLookUp.set(info.id, info);
        continue;
      }
      // Phase 2: the AI checks what has no final score. Unscored videos go
      // only when on screen or just below it; quick-pass junk is checked
      // too even though it's hidden, so a wrong guess gets corrected.
      const v = verdicts.get(info.id);
      const final = v && !v.quick;
      if (!final && (nearViewport(card) || (v && card.dataset.bytVerdict === "junk"))) {
        pending.set(info.id, info);
      }
    }
    if (toLookUp.size && !lookupTimer) lookupTimer = setTimeout(lookup, 30);
    if (pending.size && !timer && !flushing && Date.now() >= pausedUntil) {
      timer = setTimeout(flush, 250);
    }
    renderStatus();
  }

  async function lookup() {
    lookupTimer = null;
    const batch = [...toLookUp.values()].slice(0, 200);
    for (const v of batch) {
      toLookUp.delete(v.id);
      lookingUp.add(v.id);
    }
    let answer = null;
    try {
      answer = await browser.runtime.sendMessage({ type: "lookup", videos: batch });
    } catch (e) {
      answer = null;
    }
    for (const v of batch) {
      lookedUp.add(v.id);
      lookingUp.delete(v.id);
    }
    if (answer) {
      for (const [id, q] of Object.entries(answer.quick || {})) {
        if (!verdicts.has(id)) verdicts.set(id, q);
      }
      for (const [id, v] of Object.entries(answer.verdicts || {})) verdicts.set(id, v);
    }
    refresh();
    scan(); // queue phase 2 for what's left
  }

  // Send a few videos at a time, top of the page first, so scores start
  // appearing within seconds instead of after the whole page is done.
  const CHUNK = 12;
  let flushing = false;

  async function flush() {
    timer = null;
    if (flushing || Date.now() < pausedUntil) return;
    // Videos with no score at all first, then quick guesses to confirm.
    const all = [...pending.values()];
    const batch = [
      ...all.filter((v) => !verdicts.has(v.id)),
      ...all.filter((v) => verdicts.has(v.id)),
    ].slice(0, CHUNK);
    if (!batch.length) return;
    for (const v of batch) pending.delete(v.id);
    flushing = true;
    waitingSince = Date.now();
    renderStatus();
    let answer;
    try {
      answer = await browser.runtime.sendMessage({ type: "classify", videos: batch });
    } catch (e) {
      answer = { error: `can't reach the extension's background (${e.message || e})` };
    }
    flushing = false;
    waitingSince = 0;
    for (const [id, v] of Object.entries((answer && answer.verdicts) || {})) {
      verdicts.set(id, v);
    }
    // If the model is unreachable, leave the page alone for a minute
    // instead of asking again on every scroll.
    stats.error = answer && answer.error ? answer.error : null;
    if (stats.error) {
      pausedUntil = Date.now() + 60000;
      for (const v of batch) pending.set(v.id, v);
    }
    refresh();
    if (pending.size && !stats.error) timer = setTimeout(flush, 0);
  }

  // A small chip in the corner that says what the filter is doing, so
  // problems are visible without opening developer tools.
  let stats = { scored: 0, quick: 0, hidden: 0, error: null };
  let waitingSince = 0;
  setInterval(() => {
    if (waitingSince) renderStatus();
  }, 1000);
  function renderStatus() {
    let chip = document.getElementById("byt-status");
    if (!settings.aiFilter || !settings.showScores) {
      if (chip) chip.remove();
      return;
    }
    if (!chip) {
      chip = document.createElement("div");
      chip.id = "byt-status";
      (document.body || document.documentElement).append(chip);
    }
    if (stats.error) {
      chip.textContent = `Better YouTube AI: ${stats.error}`;
      chip.dataset.state = "error";
    } else {
      const wait = waitingSince ? Math.round((Date.now() - waitingSince) / 1000) : 0;
      chip.textContent = `Better YouTube AI: ${stats.scored} scored${
        stats.quick ? ` (${stats.quick} quick)` : ""
      }, ${stats.hidden} filtered${
        waitingSince ? ` · waiting for the model ${wait}s` : pending.size || timer ? " · scoring…" : ""
      }`;
      chip.dataset.state = "ok";
    }
  }

  function refresh() {
    for (const card of document.querySelectorAll("[data-byt-id]")) {
      apply(card, card.dataset.bytId);
    }
    stats.scored = document.querySelectorAll("[data-byt-score]").length;
    stats.hidden = document.querySelectorAll('[data-byt-verdict="junk"]').length;
    stats.quick = document.querySelectorAll('.byt-badge[data-quick="1"]').length;
    renderStatus();
  }

  function applyMode() {
    const html = document.documentElement;
    html.classList.toggle("byt-ai-blur", settings.filterMode === "blur");
    html.classList.toggle("byt-ai-hide", settings.filterMode !== "blur");
    html.classList.toggle("byt-show-scores", settings.showScores);
  }

  // Click on a blurred card shows it, once.
  document.addEventListener(
    "click",
    (e) => {
      if (e.target.closest && e.target.closest(".byt-badge")) return;
      const card = e.target.closest && e.target.closest('[data-byt-verdict="junk"]');
      if (!card || settings.filterMode !== "blur") return;
      e.preventDefault();
      e.stopPropagation();
      card.dataset.bytVerdict = "revealed";
    },
    true
  );

  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      scan();
    }, 200);
  }

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    const next = { ...settings };
    for (const [key, change] of Object.entries(changes)) next[key] = change.newValue;
    settings = BYT.withDefaults(next);
    applyMode();
    refresh();
    scan();
  });

  browser.storage.sync.get(BYT.DEFAULTS).then((stored) => {
    settings = BYT.withDefaults(stored);
    applyMode();
    new MutationObserver(schedule).observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
    document.addEventListener("yt-navigate-finish", schedule);
    document.addEventListener("visibilitychange", schedule);
    window.addEventListener("scroll", schedule, { passive: true });
    scan();
  });
})();
