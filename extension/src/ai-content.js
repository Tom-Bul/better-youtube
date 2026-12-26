/* global BYT_ACCOUNT, BYT, BYT_FILTER, BYT_LIBRARY, BYT_UI, browser */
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
    // Someone's channel stays as YouTube shows it (Tom, 2026-12-26): badges,
    // but nothing hidden, blurred or swapped, also not by the music switch.
    const channel = BYT_LIBRARY.onChannelPage(card, location.pathname);
    if (channel) card.dataset.bytAsIs = "1";
    else delete card.dataset.bytAsIs;
    const v = verdicts.get(id);
    if (!v) {
      // Not scored yet: a "scoring" badge holds the spot (ui.js).
      card.dataset.bytVerdict = "pending";
      delete card.dataset.bytSoft;
      BYT_UI.renderPending(card);
      return;
    }
    card.dataset.bytScore = String(v.score);
    renderBadge(card, v);
    if (card.dataset.bytVerdict === "revealed" && card.dataset.bytId === id) return;
    // Music is up to the switch in the top bar (home.js, hide.css), not
    // to how picky the filter is; only your own "hide" still hides it.
    const music = !channel && !!(v.music || v.kind === "music");
    // Your own lists (History, Watch later, playlists) show badges but hide
    // nothing: you put those videos there yourself.
    const junk = ownList() || channel ? false : music ? v.user === "hide" : BYT_FILTER.shouldHide(v, settings.strictness);
    // A video you can see, or have scrolled past, isn't pulled out of the
    // grid when its score arrives (that made the page jump, also when Sage
    // re-scored something above you): it fades into a placeholder that
    // keeps its space. Only videos still below the screen are removed.
    // The same goes for music that the music switch hides.
    // Music only counts as going out while the switch hides it; when you
    // flip the switch yourself, music goes cleanly (musicSwitched below).
    // "Bring it back" on a swapped card (swap.js) shows this one, music or not.
    const shown = card.dataset.bytSwapped === "off";
    const musicOut = music && !shown && settings.musicMode === "hide";
    const wasOut = card.dataset.bytVerdict === "junk" || card.dataset.bytMusic === "1";
    if ((junk || musicOut) && !wasOut) {
      if (seenOrAbove(card)) card.dataset.bytSoft = "1";
      else delete card.dataset.bytSoft;
    }
    if (!junk && !music) delete card.dataset.bytSoft;
    card.dataset.bytMusic = music && !shown ? "1" : "";
    card.dataset.bytVerdict = junk ? "junk" : "keep";
    card.dataset.bytReason = junk ? BYT_UI.filteredText(v) : "";
  }

  const ownList = () => /^\/(feed\/(history|library|playlists|you|liked)|playlist)\b/.test(location.pathname);

  // On screen or above it: removing it would move what you're looking at.
  function seenOrAbove(el) {
    const r = el.getBoundingClientRect();
    return !!(r.width || r.height) && r.top < window.innerHeight;
  }

  // Score badge with −/+ and a menu to correct the AI (drawn by ui.js).
  function renderBadge(card, v) {
    BYT_UI.renderBadge(card, v);
  }

  // −/+ and the ⋯ menu live in ui.js; it tells us the new verdict.
  document.addEventListener("byt-verdict", (e) => {
    const { id, verdict } = e.detail || {};
    if (!id || !verdict) return;
    verdicts.set(id, verdict);
    for (const card of document.querySelectorAll(`[data-byt-id="${CSS.escape(id)}"]`)) {
      if (card.dataset.bytVerdict === "revealed") delete card.dataset.bytVerdict;
    }
    refresh();
  });

  function nearViewport(el) {
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return false; // hidden, e.g. inactive tab panels
    return r.bottom > -200 && r.top < window.innerHeight * 2;
  }

  const sentLater = new Set();
  function hasSize(el) {
    const r = el.getBoundingClientRect();
    return !!(r.width || r.height);
  }

  function scan() {
    // Background tabs wait: the model's time goes to the tab you're looking at.
    if (!settings.aiFilter || document.hidden) return;
    const later = []; // unscored cards further down the page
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
        delete card.dataset.bytSoft;
        if (card.dataset.bytSwapped === "off") delete card.dataset.bytSwapped;
      }
      apply(card, info.id);
      if (!lookedUp.has(info.id)) {
        if (!lookingUp.has(info.id)) toLookUp.set(info.id, { ...info, shownOn: BYT_LIBRARY.publicPlace(card, location.pathname) });
        continue;
      }
      // Phase 2: the AI checks what has no final score. Unscored videos go
      // only when on screen or just below it; quick-pass junk is checked
      // too even though it's hidden, so a wrong guess gets corrected.
      const v = verdicts.get(info.id);
      const final = v && !v.quick;
      if (!final && (nearViewport(card) || (v && card.dataset.bytVerdict === "junk"))) {
        pending.set(info.id, info);
      } else if (!final && !pending.has(info.id) && !sentLater.has(info.id) && hasSize(card)) {
        later.push(info);
      }
    }
    // When everything near the screen is done, Scout carries on down the
    // page, a batch at a time, so it really finishes before Sage starts
    // (and the corner pill's "Scout is sorting" is true).
    if (!pending.size && !flushing && later.length) {
      for (const info of later.slice(0, 12)) {
        sentLater.add(info.id); // once: a video the AI can't answer isn't retried forever
        pending.set(info.id, info);
      }
    }
    if (toLookUp.size && !lookupTimer) lookupTimer = setTimeout(lookup, 0);
    if (pending.size && !timer && !flushing && Date.now() >= pausedUntil) {
      timer = setTimeout(flush, 250);
    }
    renderStatus();
  }

  // An answer that was on its way while you changed a video, or while the
  // bigger model checked it, must not undo that.
  function setVerdict(id, v) {
    const current = verdicts.get(id);
    if (current && current.user && !v.user && !current.byChannel) return;
    if (current && current.refined && !v.refined && !v.user) return;
    verdicts.set(id, v);
  }

  async function lookup() {
    lookupTimer = null;
    const batch = [...toLookUp.values()].slice(0, 200);
    for (const v of batch) {
      toLookUp.delete(v.id);
      lookingUp.add(v.id);
    }
    // Saved scores straight from storage, before anything else: no waiting
    // for the background script to wake up.
    try {
      const saved = await BYT_ACCOUNT.read(batch.map((v) => BYT_FILTER.scoreKey(v.id)));
      let found = 0;
      for (const v of batch) {
        const hit = saved[BYT_FILTER.scoreKey(v.id)];
        if (hit) {
          verdicts.set(v.id, BYT_FILTER.forModel(hit, settings.model));
          found++;
        }
      }
      if (found) refresh();
    } catch (e) {
      // fall through to the background lookup
    }
    let answer = null;
    try {
      // Where you are now: YouTube changes pages without reloading, so the
      // background can't tell from the tab's first address.
      answer = await BYT_ACCOUNT.send({ type: "lookup", videos: batch, where: BYT_LIBRARY.whereFromPath(location.pathname) });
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
      for (const [id, v] of Object.entries(answer.verdicts || {})) setVerdict(id, v);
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
      answer = await BYT_ACCOUNT.send({ type: "classify", videos: batch });
    } catch (e) {
      answer = { error: `can't reach the extension's background (${e.message || e})` };
    }
    flushing = false;
    waitingSince = 0;
    for (const [id, v] of Object.entries((answer && answer.verdicts) || {})) setVerdict(id, v);
    // If the model is unreachable, leave the page alone instead of asking
    // again on every scroll, and check now and then whether it's back.
    stats.error = answer && answer.error ? answer.error : null;
    if (stats.error) {
      pausedUntil = Date.now() + 60000;
      for (const v of batch) pending.set(v.id, v);
      checkAiSoon();
    } else retryMs = 0;
    refresh();
    if (pending.size && !stats.error) timer = setTimeout(flush, 0);
    else if (!stats.error) scan(); // more of the page left for Scout?
  }

  // While the AI is off: ask every 15 s at first, then less often (up to
  // every 2 minutes), and carry on as soon as Ollama answers.
  let retryTimer = null;
  let retryMs = 0;
  function checkAiSoon() {
    if (retryTimer) return;
    retryMs = Math.min(retryMs ? retryMs * 2 : 15000, 120000);
    retryTimer = setTimeout(async () => {
      retryTimer = null;
      let up = false;
      try {
        up = !!(await BYT_ACCOUNT.send({ type: "aiUp" })).up;
      } catch (e) {
        up = false;
      }
      if (up) aiBack();
      else checkAiSoon();
    }, retryMs);
  }
  function aiBack() {
    clearTimeout(retryTimer);
    retryTimer = null;
    retryMs = 0;
    pausedUntil = 0;
    stats.error = null;
    renderStatus();
    scan();
  }

  // A small chip in the corner that says what the filter is doing, so
  // problems are visible without opening developer tools.
  let stats = { scored: 0, quick: 0, hidden: 0, error: null };
  let waitingSince = 0;
  setInterval(() => {
    if (waitingSince) renderStatus();
  }, 1000);
  function renderStatus() {
    BYT_UI.renderStatus({
      enabled: settings.aiFilter && settings.showScores,
      stats,
      waitingSince,
      busy: pending.size > 0 || !!timer,
      filterMode: settings.filterMode,
    });
  }

  // Flipping the music switch removes music at once (no placeholders),
  // and the page is scrolled so the video you were looking at stays put.
  // Where things were is noted on each scroll, before the switch changes
  // the page.
  let anchors = [];
  function noteAnchors() {
    anchors = [];
    for (const card of document.querySelectorAll("[data-byt-id]")) {
      const r = card.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      if (r.bottom <= 0) continue;
      if (r.top >= window.innerHeight) break;
      anchors.push({ card, top: r.top });
      if (anchors.length >= 24) break;
    }
  }
  let anchorTimer = null;
  let tidyTimer = null;
  window.addEventListener(
    "scroll",
    () => {
      clearTimeout(anchorTimer);
      anchorTimer = setTimeout(noteAnchors, 120);
      clearTimeout(tidyTimer);
      tidyTimer = setTimeout(tidyAbove, 700);
    },
    { passive: true }
  );

  // Placeholders you've scrolled past are taken out once you stop
  // scrolling, but only when nothing you can see moves: the page is
  // scrolled by exactly the space they took. In a grid that's only true
  // for some counts (taking out a whole row's worth keeps every video in
  // its column), so a few counts are tried, measured, and put back if the
  // videos on screen would shift. All of it happens before the browser
  // draws, so a try that's put back is never seen. A placeholder with a
  // good video swapped in (swap.js) is no gap: it stays where it is.
  function tidyAbove() {
    tidyTimer = null;
    if (document.hidden) return;
    const above = [...document.querySelectorAll('[data-byt-soft="1"]:not([data-byt-swapped="1"])')].filter((card) => {
      const r = card.getBoundingClientRect();
      return (r.width || r.height) && r.bottom < -40;
    });
    if (!above.length) return;
    const seen = [];
    for (const card of document.querySelectorAll("[data-byt-id]")) {
      const r = card.getBoundingClientRect();
      if ((!r.width && !r.height) || r.bottom <= 0 || (card.dataset.bytSoft === "1" && card.dataset.bytSwapped !== "1")) continue;
      if (r.top >= window.innerHeight) break;
      seen.push({ card, top: r.top, left: r.left });
      if (seen.length >= 30) break;
    }
    if (!seen.length) return;
    for (let k = above.length, tries = 0; k >= 1 && tries < 8; k--, tries++) {
      const out = above.slice(0, k);
      for (const card of out) card.dataset.bytSoft = "out";
      const moved = seen[0].card.getBoundingClientRect().top - seen[0].top;
      const still = seen.every(({ card, top, left }) => {
        const r = card.getBoundingClientRect();
        return (r.width || r.height) && Math.abs(r.left - left) < 1 && Math.abs(r.top - top - moved) < 1;
      });
      if (still) {
        if (Math.abs(moved) >= 1) window.scrollBy(0, moved);
        noteAnchors();
        return;
      }
      for (const card of out) card.dataset.bytSoft = "1";
    }
  }
  const musicState = () =>
    ["byt-music-hide", "byt-music-only"].filter((c) => document.documentElement.classList.contains(c)).join();
  let musicClasses = musicState();
  new MutationObserver(() => {
    const now = musicState();
    if (now === musicClasses) return;
    musicClasses = now;
    musicSwitched();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  // Music the music switch hides counts too (Tom saw "Nothing hidden
  // here" next to a swapped-in video), but by itself: a click on the pill
  // shows junk, not music.
  function countMusic() {
    const noMusic = document.documentElement.classList.contains("byt-music-hide");
    stats.music = noMusic ? document.querySelectorAll('[data-byt-music="1"]:not([data-byt-verdict="junk"])').length : 0;
  }
  function musicSwitched() {
    for (const card of document.querySelectorAll('[data-byt-music="1"][data-byt-soft="1"]')) delete card.dataset.bytSoft;
    const still = anchors.find(({ card }) => {
      if (!card.isConnected) return false;
      const r = card.getBoundingClientRect();
      return !!(r.width || r.height);
    });
    if (still) {
      const moved = still.card.getBoundingClientRect().top - still.top;
      if (Math.abs(moved) > 1) window.scrollBy(0, moved);
    }
    noteAnchors();
    // home.js sets the class after refresh() has run for the same setting.
    countMusic();
    renderStatus();
  }

  function refresh() {
    for (const card of document.querySelectorAll("[data-byt-id]")) {
      apply(card, card.dataset.bytId);
    }
    stats.scored = document.querySelectorAll("[data-byt-score]").length;
    stats.hidden = document.querySelectorAll('[data-byt-verdict="junk"]').length;
    countMusic();
    stats.quick = document.querySelectorAll('.byt-badge[data-quick="1"]').length;
    renderStatus();
    noteAnchors();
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
      if (e.target.closest && e.target.closest(".byt-badge, .byt-menu, .byt-swap")) return;
      const card = e.target.closest && e.target.closest('[data-byt-verdict="junk"]');
      const peeking = document.documentElement.classList.contains("byt-peek");
      if (!card || (settings.filterMode !== "blur" && !peeking && card.dataset.bytSoft !== "1")) return;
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
    }, 80);
  }

  // Full checks finish in the background, one video at a time, and their
  // scores arrive here.
  browser.runtime.onMessage.addListener((msg) => {
    if (BYT_ACCOUNT.isQuiet()) return undefined; // for whoever is signed in now
    if (msg && msg.type === "ai-back") {
      if (stats.error) aiBack();
      return undefined;
    }
    if (!msg || msg.type !== "verdicts") return undefined;
    for (const [id, v] of Object.entries(msg.verdicts || {})) setVerdict(id, v);
    refresh();
    return undefined;
  });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    const next = { ...settings };
    for (const [key, change] of Object.entries(changes)) next[key] = change.newValue;
    settings = BYT.withDefaults(next);
    // Sprout's look on or off changes no score, so nothing is worked out
    // again while the switch glides; only what's on screen now is looked at,
    // once it's at rest.
    if (Object.keys(changes).join() === "myHome") {
      setTimeout(scan, 1500);
      return;
    }
    // Another model: what's on the page becomes provisional and is scored again.
    if (changes.model) {
      for (const [id, v] of verdicts) verdicts.set(id, BYT_FILTER.forModel(v, settings.model));
      pausedUntil = 0;
    }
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
