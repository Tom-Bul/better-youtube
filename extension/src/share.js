/* global BYT_ACCOUNT, store, BYT_FILTER, BYT_LIBRARY, F, L, cacheKey, aiPart, blockKey, log, memoryLoaded, memory, browser, askOllama, getModel, getReview, reviewModelInstalled, reviewInstalled, scheduleReview, pump, waiting, deepQueue, aiDownSince, UNREACHABLE, running:writable, runningDeep:writable, BATCH, REVIEW_REST_MS */
// Sharing: sends the good videos (6 and up) your AI found to Sprout's shared
// list, when you switch it on, and reads the good videos of everyone.
//
// Everyone's list needs one yardstick, but your own scores lean towards your
// taste: your marks are examples in the prompt. So a video that looks good
// is scored once more by the same rules without your marks, 12 at a time
// while the AI is idle, from what's already saved here. Sage gives it, and
// what Sage rates high goes to Scout too: a 9 or 10 needs both. Only that
// neutral score is shared; your own scores stay as they are, on this computer.
//
// Sent per video: YouTube's id, title, channel, length, upload time, and the
// neutral score, kind, goal, themes and model. Never sent: what you watched,
// your goals, your own marks, or videos known only from a link, a search,
// your history or a playlist.
//
// Loaded after background.js and uses its helpers; the pure part at the top
// is shared with the tests.
//
// Storage (storage.local):
//   share      { on, joined, token, lastSent, error }  (kept in the backup)
//   nt:<id>    the neutral score of a video
//   shareSent  { <id>: short hash of what was last sent, or "low" }
//   shareRun   { at, day, videos }  last run, and how many went out that day
//   shared     { at, people, version, videos }  the last list read from the server
//   sharedAt   when the server last said that list is still the newest

(function (root) {
  const F = typeof module !== "undefined" && module.exports ? require("./filter.js") : root.BYT_FILTER;

  // Only videos YouTube showed you in a public place (BYT_LIBRARY.
  // publicPlace), never ones known just from a link, your history or a
  // playlist: those would say what you watch, and may be unlisted. The older
  // "where" counts can't be used: they missed page changes within a tab.
  const shownByYouTube = (lib) => Object.values(lib.shown || {}).some((n) => n > 0);

  const GOOD = 6; // what's shared
  const WORTH_ASKING = 5; // your score from which the neutral one is asked

  // Is this video worth a neutral score? `ai` is the AI's own verdict,
  // without your marks. Guesses from rules, words or the channel don't count.
  function candidate(lib, ai) {
    if (!lib || !lib.id || !lib.title || !ai || !shownByYouTube(lib)) return false;
    if (!ai.model || ai.quick || ai.rule || ai.fromChannel || ai.music || ai.kind === "music" || ai.byChannel) return false;
    return F.capScore(ai).score >= WORTH_ASKING;
  }

  // What gets sent for one video, or null when its neutral score isn't good.
  // Themes come from the video's full check: they say what it's about.
  function record(lib, neutral, ai) {
    if (!lib || !lib.id || !lib.title || !neutral || neutral.music || !shownByYouTube(lib)) return null;
    // With the full check's themes, which tell fiction from real subjects.
    const themes = (ai && Array.isArray(ai.themes) && ai.themes) || neutral.themes;
    const seen = themes ? { ...neutral, themes } : neutral;
    const v = F.artSettled(neutral) ? F.judged(seen, lib.title) : F.capScore(seen);
    if (!v.kind || !(v.score >= GOOD)) return null;
    const out = { id: lib.id, title: lib.title, channel: lib.channel || "", score: v.score, kind: v.kind };
    if (v.quality) out.quality = v.quality;
    if (Array.isArray(v.goals) && v.goals[0]) out.goal = v.goals[0];
    if (ai && Array.isArray(ai.themes) && ai.themes.length) out.themes = ai.themes.slice(0, 3);
    if (lib.durationSec > 0) out.seconds = Math.round(lib.durationSec);
    if (lib.uploadedAt) out.uploaded = Math.floor(lib.uploadedAt / 864e5) * 864e5;
    out.model = v.model;
    out.level = v.level || 1;
    out.rules = v.pv || 1;
    return out;
  }

  // Can Scout's own look still change the score? A 9 or 10 needs both AIs
  // (growthScore in filter.js), so only what Sage alone rates high.
  function wantsScout(neutral, rec) {
    if (!rec || !neutral.refined || "fast" in neutral || (neutral.pv || 1) < F.PROMPT_VERSION) return false;
    return F.GROWTH.includes(rec.kind) && (rec.quality === "high" || rec.quality === "top");
  }

  // Tells whether a record changed since it was sent. The upload time is
  // left out: it's worked out from "3 weeks ago", so it drifts.
  function fingerprint(rec) {
    const { uploaded, ...rest } = rec;
    const s = JSON.stringify(rest);
    let a = 0xdeadbeef;
    let b = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      a = Math.imul(a ^ c, 2654435761);
      b = Math.imul(b ^ c, 1597334677);
    }
    return (a >>> 0).toString(36) + (b >>> 0).toString(36);
  }

  function clock(seconds) {
    if (!seconds) return "";
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = String(Math.round(seconds % 60)).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
  }

  function age(uploaded, now) {
    const days = Math.floor((now - uploaded) / 864e5);
    const say = (n, unit) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
    if (days < 1) return "today";
    if (days < 7) return say(days, "day");
    if (days < 31) return say(Math.floor(days / 7), "week");
    if (days < 365) return say(Math.floor(days / 30.5), "month");
    return say(Math.floor(days / 365), "year");
  }

  // What the shared list says about a video, in the shape of a verdict.
  const verdictOf = (v) => ({
    score: v.score,
    kind: v.kind,
    ...(v.quality ? { quality: v.quality } : {}),
    goals: v.goal ? [v.goal] : [],
    themes: v.themes || [],
  });
  // The same as a first guess on YouTube, until your own AI has looked.
  const guess = (v) => ({ ...verdictOf(v), quick: "shared" });

  // A video from the shared list, in the shape the "library" message uses.
  function item(v, { lib, own, watch, watchedFraction, sentByYou }, now = Date.now()) {
    const mark = own && own.user ? own : null;
    return {
      ...(lib || {}),
      id: v.id,
      title: v.title,
      channel: v.channel,
      durationSec: v.seconds || null,
      durationText: clock(v.seconds),
      ...(v.uploaded ? { uploadedAt: v.uploaded, ageText: age(v.uploaded, now) } : {}),
      verdict: mark || {
        ...verdictOf(v),
        ...(v.level >= 2 ? { refined: "shared" } : {}), // Sage's mark on the badge
      },
      watch: watch || null,
      watchedFraction: watchedFraction || 0,
      by: v.sprouts,
      mine: !!lib, // in your library too, whoever shared it
      sentByYou: !!sentByYou,
    };
  }

  const api = { GOOD, shownByYouTube, candidate, record, wantsScout, fingerprint, guess, item, clock, age };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT_SHARE = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

// ---------- In the background ----------
(function () {
  "use strict";
  if (typeof browser === "undefined" || typeof memoryLoaded === "undefined") return; // tests of the part above
  const S = globalThis.BYT_SHARE;
  // The shared list (server/). Empty: sharing isn't offered.
  const SERVER = globalThis.BYT_SHARE_SERVER ?? "https://sprout.sprout-app.workers.dev";
  const SEND_EVERY_MS = 10 * 60000;
  // Every look at Everyone asks the server whether the list changed, which
  // costs it next to nothing; the list itself only comes when it did.
  const CHECK_EVERY_MS = 30000;
  const WAIT_FOR_LIST_MS = 1500; // then the saved list is shown first
  const PER_REQUEST = 100;
  const PER_RUN = 20; // requests
  const PER_DAY = 8000; // videos, so a big library spreads over a few days
  const MAX_VIDEOS = 2000;
  const LOW = "low"; // in shareSent: told the server it isn't good
  const neutralKey = (id) => `nt:${id}`;
  // Firefox 140+ lists these under the add-on's permissions, where they can
  // be taken back at any time.
  const CONSENT = ["websiteContent", "browsingActivity"];

  const getShare = async () => (await store.get({ share: {} })).share || {};
  // One change at a time: each reads the record before writing it, and two
  // at once could switch sharing back on.
  let changes = Promise.resolve();
  const setShare = (change) => {
    const job = async () => {
      const next = { ...(await getShare()), ...change };
      await store.set({ share: next });
      return next;
    };
    return (changes = changes.then(job, job));
  };

  async function request(path, body) {
    let res;
    try {
      res = await fetch(`${SERVER}/v1/${path}`, {
        credentials: "omit",
        signal: AbortSignal.timeout(20000),
        ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
    } catch (e) {
      throw new Error("offline");
    }
    let answer = null;
    try {
      answer = await res.json();
    } catch (e) {
      // not from our server
    }
    if (!res.ok || !answer) throw new Error((answer && answer.error) || `server error ${res.status}`);
    return answer;
  }

  async function consented() {
    const { data_collection: given = [] } = await browser.permissions.getAll();
    return CONSENT.every((c) => given.includes(c));
  }

  // Sharing stops when Firefox no longer has your OK. Removing the add-on to
  // load a new version drops it too, so the panel and the Everyone page say
  // that sharing stopped and how to go on.
  async function stoppedByFirefox(share) {
    if (!share.on || (await consented())) return false;
    await setShare({ on: false, error: "permission taken back" });
    return true;
  }

  // unasked: videos that still need a neutral score. half: Sage's alone, and
  // Scout's could raise it. out: what's shared now.
  // sent: hashes of what the server has. low: videos on the shared list that
  // your AI finds aren't good, so the server can weigh that too.
  async function gather() {
    await memoryLoaded;
    const all = await store.get(null);
    const sent = all.shareSent || {};
    const unasked = [];
    const half = [];
    const out = [];
    const low = [];
    const listed = new Set(((all.shared && all.shared.videos) || []).map((v) => v.id));
    for (const [k, lib] of Object.entries(all)) {
      if (!k.startsWith(L.LIB) || !lib) continue;
      const ai = aiPart(all[cacheKey(lib.id)]);
      const neutral = all[neutralKey(lib.id)];
      if ((!neutral || neutral.pv < F.PROMPT_VERSION) && S.candidate(lib, ai)) unasked.push({ lib, ai });
      const rec = S.record(lib, neutral, ai);
      if (S.wantsScout(neutral, rec)) half.push({ lib, neutral });
      if (rec) out.push(rec);
      else if (neutral && S.shownByYouTube(lib) && sent[lib.id] !== LOW && (sent[lib.id] || listed.has(lib.id))) {
        low.push({ id: lib.id, low: true, level: neutral.level || 1, rules: neutral.pv || 1 });
      }
    }
    return { unasked, half, out, sent, low };
  }
  const toSend = ({ out, sent, low }) => [...out.filter((r) => sent[r.id] !== S.fingerprint(r)), ...low];

  // One batch of neutral scores while the AI has nothing else to do, best
  // videos first. background.js calls it; true means it ran a batch and has
  // arranged what comes next. On-screen videos cancel it at once.
  const asked = new Set(); // no answer this session: not again
  const forPrompt = ({ lib }) => ({
    id: lib.id,
    title: lib.title,
    channel: lib.channel,
    duration: lib.durationText,
    meta: [lib.viewsText, lib.ageText].filter(Boolean).join(", "),
    category: lib.category,
    tags: lib.tags,
  });
  let asking = false;
  async function neutralBatch() {
    if (!SERVER || asking || running || aiDownSince) return false;
    asking = true;
    let started = false;
    try {
      const share = await getShare();
      if (!share.on || !share.joined) return false;
      const found = await gather();
      const scout = await getModel();
      const todo = found.unasked.filter(({ lib }) => !asked.has(lib.id));
      // One model asked twice isn't two opinions.
      const half = found.half.filter(({ lib, neutral }) => !asked.has(`scout:${lib.id}`) && neutral.model !== scout);
      if (!todo.length && !half.length) return false;
      // Swapping models takes a while, so Scout waits for a full batch.
      const second = half.length >= BATCH || !todo.length;
      const picked = second
        ? half.slice(0, BATCH)
        : todo.sort((a, b) => b.ai.score - a.ai.score || (b.lib.lastSeen || 0) - (a.lib.lastSeen || 0)).slice(0, BATCH);
      const videos = picked.map(forPrompt);
      const review = await getReview();
      const sage = !second && review.on && (await reviewModelInstalled(review.model));
      const model = sage ? reviewInstalled.name || review.model : scout;
      if (running || waiting.length || deepQueue.size) return false;
      const giveUp = (lib) => asked.add(second ? `scout:${lib.id}` : lib.id);
      running = started = true;
      const abort = new AbortController();
      runningDeep = { abort, item: null };
      try {
        const answer = await askOllama(videos, model, { kind: "neutral", neutral: true, keepAlive: "10m", signal: abort.signal });
        const entries = {};
        for (const { lib, neutral } of picked) {
          const a = answer[lib.id];
          if (!a) giveUp(lib);
          else if (second) entries[neutralKey(lib.id)] = { ...neutral, fast: a.kind || "music", fastScore: a.score, fastQuality: a.quality || null, fastModel: model, fastPv: F.PROMPT_VERSION };
          else entries[neutralKey(lib.id)] = { ...a, model, level: sage ? 2 : 1, ...(sage ? { refined: model } : {}), pv: F.PROMPT_VERSION, art: F.ART_RULES, t: Date.now() };
        }
        await store.set(entries);
        sendWhenReady().catch((e) => console.warn("sharing", e));
      } catch (e) {
        // Cancelled, or the AI is off: these get their turn later.
        const later = abort.signal.aborted || UNREACHABLE.test(String(e.message || e));
        if (!later) for (const { lib } of picked) giveUp(lib);
      }
      return true;
    } finally {
      asking = false;
      if (started) {
        running = false;
        runningDeep = null;
        if (waiting.length || deepQueue.size) pump();
        else scheduleReview(REVIEW_REST_MS);
      }
    }
  }
  globalThis.BYT_SHARE_IDLE = neutralBatch;
  globalThis.BYT_SHARE_SEND = () => inTurn(send); // for the tests

  // Sending, stopping and deleting take turns, so nothing is sent after you
  // switched sharing off or while it's being deleted.
  let turn = Promise.resolve();
  const inTurn = (job) => (turn = turn.then(job, job));

  // When it last ran and how much went out today are saved: Firefox puts
  // the background to sleep between uses, which clears its memory.
  const getRun = async () => (await store.get({ shareRun: {} })).shareRun || {};
  async function send() {
    let share = await getShare();
    if (!SERVER || !share.on || !share.joined || !share.token) return;
    if (await stoppedByFirefox(share)) return;
    const found = await gather();
    const { sent } = found;
    const queue = toSend(found);
    const day = new Date().toISOString().slice(0, 10);
    const run = await getRun();
    const today = { ...run, day, videos: run.day === day ? run.videos : 0 };
    let done = 0;
    let stop = false; // no use trying again by itself
    try {
      for (let i = 0; i < queue.length && i < PER_REQUEST * PER_RUN && today.videos < PER_DAY; i += PER_REQUEST) {
        share = await getShare();
        if (!share.on) break;
        const videos = queue.slice(i, i + PER_REQUEST);
        await request("scores", { token: share.token, videos });
        for (const r of videos) sent[r.id] = r.low ? LOW : S.fingerprint(r);
        done += videos.length;
        today.videos += videos.length;
        await store.set({ shareSent: sent, shareRun: today });
        await setShare({ lastSent: Date.now(), error: null });
      }
    } catch (e) {
      const error = String(e.message || e);
      stop = error === "not joined";
      if (error === "enough for today") {
        today.videos = PER_DAY; // the rest goes out tomorrow
        await store.set({ shareRun: today });
      }
      await setShare({ error, ...(stop ? { joined: false, on: false } : {}) });
      log({ type: "error", kind: "sharing", error });
    }
    if (done < queue.length && !stop && today.videos < PER_DAY) await planRound();
    if (!done) return;
    log({ type: "shared", videos: done, waiting: queue.length - done });
    // The saved copy of the list lacks these: the next look asks again.
    const { shared } = await store.get({ shared: null });
    if (shared) await store.set({ shared: { ...shared, stale: true } });
  }

  // The first videos go out as soon as they have a neutral score, so you
  // see it work. After that there's a round every ten minutes, and an alarm
  // wakes the background for it when no YouTube tab does.
  const ALARM = "share";
  const nextRound = async () => Math.max(Date.now(), ((await getRun()).at || 0) + SEND_EVERY_MS);
  async function planRound() {
    if (browser.alarms) browser.alarms.create(ALARM, { when: (await nextRound()) + 1000 });
  }
  async function sendWhenReady() {
    const share = await getShare();
    if (!share.on || !share.joined) return;
    if (share.lastSent) await planRound();
    else sendIfDue(true);
  }
  if (browser.alarms) {
    browser.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === ALARM) sendIfDue();
    });
  }

  let lastRun = 0;
  function sendIfDue(now = false) {
    if (!SERVER || (!now && Date.now() - lastRun < SEND_EVERY_MS)) return;
    lastRun = Date.now();
    inTurn(async () => {
      const [run, share] = await Promise.all([getRun(), getShare()]);
      if (!share.on || !share.joined) return;
      if (!now && Date.now() - (run.at || 0) < SEND_EVERY_MS) {
        lastRun = run.at; // the background slept since: due ten minutes after that round
        return;
      }
      await store.set({ shareRun: { ...run, at: Date.now() } });
      await send();
    }).catch((e) => console.warn("sharing", e));
  }

  // The code you typed while Firefox asks for permission: its prompt can
  // close the panel, and then nobody else would finish the job.
  let pending = null; // { code, at }
  if (browser.permissions && browser.permissions.onAdded) {
    browser.permissions.onAdded.addListener(async () => {
      const p = pending;
      if (!p || Date.now() - p.at > 5 * 60000 || !(await consented())) return;
      pending = null;
      const r = await shareSet({ on: true, code: p.code });
      if (!r.ok) await setShare({ error: r.error });
    });
  }

  async function shareSet({ on, code, waitForPermission }) {
    if (!SERVER) return { ok: false, error: "not available" };
    if (on && waitForPermission) {
      pending = { code, at: Date.now() };
      return { ok: true, waiting: true };
    }
    pending = null;
    if (!on) {
      // At once, not in turn: a send in progress stops before its next request.
      await setShare({ on: false, error: null });
      return { ok: true };
    }
    if (!(await consented())) return { ok: false, error: "no permission" };
    const result = await join(code, { on: true });
    if (result.ok) sendIfDue(true);
    return result;
  }

  // Joining lets you see everyone's videos. Sharing yours is a separate choice.
  const join = (code, more) =>
    inTurn(async () => {
      const share = await getShare();
      const token = share.token || [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
      if (!share.joined) {
        try {
          await request("join", { token, code: String(code || "") });
        } catch (e) {
          return { ok: false, error: String(e.message || e) };
        }
      }
      await setShare({ ...more, joined: true, token, error: null });
      return { ok: true };
    });

  async function shareDelete() {
    await setShare({ on: false });
    return inTurn(async () => {
      const share = await getShare();
      if (!share.token) return { ok: true, removed: 0 };
      try {
        const { removed } = await request("forget", { token: share.token });
        await changes;
        await store.remove(["share", "shareSent", "shareRun", "shared", "sharedAt"]);
        scores = null;
        log({ type: "shared-deleted", videos: removed });
        return { ok: true, removed };
      } catch (e) {
        return { ok: false, error: String(e.message || e) };
      }
    });
  }

  async function shareStatus() {
    if (!SERVER) return { available: false, on: false, joined: false, sent: 0, waiting: 0, checking: 0, lastSent: null, people: null, error: null };
    await stoppedByFirefox(await getShare());
    const [share, found, { shared }, next] = await Promise.all([getShare(), gather(), store.get({ shared: null }), nextRound()]);
    const waiting = toSend(found).length;
    return {
      available: true,
      on: !!share.on,
      joined: !!share.joined,
      sent: Object.values(found.sent).filter((h) => h !== LOW).length,
      waiting,
      nextAt: share.on && share.joined && waiting ? next : null, // when they go out
      checking: found.unasked.length, // still to get a neutral score
      lastSent: share.lastSent || null,
      people: shared ? shared.people : null,
      error: share.error || null,
    };
  }

  // What would be sent, to look at before switching sharing on. Videos
  // without a neutral score yet show your AI's score for now.
  async function sharePreview() {
    const { out, unasked } = await gather();
    const have = new Set(out.map((r) => r.id));
    for (const { lib, ai } of unasked) {
      const rec = !have.has(lib.id) && S.record(lib, ai, ai);
      if (rec) out.push({ ...rec, level: 1 });
    }
    return { total: out.length, examples: out.sort((a, b) => b.score - a.score).slice(0, 5) };
  }

  // The whole list is read at once and filtered on this computer, so the
  // server never learns which goals or videos you look for.
  // The server keeps a "not good" only while someone else lists the video.
  // For one that's newly listed, yours is told again.
  async function sayAgain(before, now) {
    const old = new Set(before.map((v) => v.id));
    const { shareSent: sent = {} } = await store.get({ shareSent: {} });
    const again = now.filter((v) => !old.has(v.id) && sent[v.id] === LOW);
    if (!again.length) return;
    for (const v of again) delete sent[v.id];
    await store.set({ shareSent: sent });
  }
  // On YouTube, a video without a score of your own shows what the shared
  // list says, as a first guess: your own AI and marks take its place. The
  // server isn't told which videos you see: the whole list is saved here,
  // and fetched again when it's six hours old.
  const REFRESH_MS = 6 * 60 * 60000;
  const RETRY_MS = 10 * 60000;
  let scores = null; // Map of the saved list; null: read it again
  let scoresAt = 0;
  let askedAt = 0;
  async function sharedScores(ids) {
    if (!SERVER || !ids.length || !(await getShare()).joined) return {};
    if (!scores) {
      const { shared, sharedAt } = await store.get({ shared: null, sharedAt: 0 });
      scores = new Map(((shared && shared.videos) || []).map((v) => [v.id, v]));
      scoresAt = shared ? Math.max(shared.at, sharedAt) : 0;
    }
    const now = Date.now();
    if (now - scoresAt > REFRESH_MS && now - askedAt > RETRY_MS) {
      askedAt = now;
      reading ||= readShared(true).finally(() => (reading = null)); // for the next page, not this one
    }
    return Object.fromEntries(ids.filter((id) => scores.has(id)).map((id) => [id, S.guess(scores.get(id))]));
  }
  globalThis.BYT_SHARED = sharedScores;

  let reading = null;
  async function readShared(force) {
    const share = await getShare();
    if (!share.joined || !share.token) return { shared: null, error: "not joined" };
    const { shared, sharedAt } = await store.get({ shared: null, sharedAt: 0 });
    if (!force && shared && !shared.stale && Date.now() - Math.max(shared.at, sharedAt) < CHECK_EVERY_MS) return { shared, error: null };
    try {
      const videos = [];
      let next = null;
      let people = 0;
      // The first page's: when the list changes while it's being read, the
      // next look sees that and reads it again.
      let version;
      do {
        const have = !next && shared && shared.version ? { have: shared.version } : {};
        const page = await request("videos", { token: share.token, ...(next ? { after: next } : have) });
        if (page.same) {
          const { stale, ...same } = shared;
          await store.set({ sharedAt: Date.now(), ...(stale ? { shared: same } : {}) });
          scoresAt = Date.now();
          return { shared: same, error: null };
        }
        version ??= page.version;
        videos.push(...page.videos);
        people = page.people;
        next = page.next;
      } while (next && videos.length < MAX_VIDEOS);
      const fresh = { at: Date.now(), people, ...(version ? { version } : {}), videos: videos.slice(0, MAX_VIDEOS) };
      await store.set({ shared: fresh });
      scores = null;
      if (shared) inTurn(() => sayAgain(shared.videos, fresh.videos));
      return { shared: fresh, error: null };
    } catch (e) {
      const error = String(e.message || e);
      if (error === "not joined") {
        // The server doesn't know this Sprout (any more).
        await setShare({ joined: false, on: false, error });
        await store.remove(["shared", "sharedAt"]);
        scores = null;
        return { shared: null, error };
      }
      return { shared, error };
    }
  }

  // savedOnly: for the swaps on YouTube, which ask often. The server is left
  // alone while the saved list is less than six hours old.
  async function sharedVideos({ force, savedOnly } = {}) {
    if (!SERVER) return { ok: false, items: [], people: 0, updatedAt: null, error: "not available" };
    const { shared: list, sharedAt } = await store.get({ shared: null, sharedAt: 0 });
    let answer;
    if (savedOnly && list && Date.now() - Math.max(list.at, sharedAt) < REFRESH_MS) {
      answer = (await getShare()).joined ? { shared: list, error: null } : { shared: null, error: "not joined" };
    } else {
      reading ||= readShared(force).finally(() => (reading = null));
      // A slow server doesn't hold up the page: the saved list first. A newer
      // one is saved when it comes, which the page notices.
      const saved = force ? null : list;
      answer = await (saved && saved.videos.length
        ? Promise.race([reading, new Promise((done) => setTimeout(done, WAIT_FOR_LIST_MS, { shared: saved, error: null }))])
        : reading);
    }
    const { shared, error } = answer;
    if (!shared) return { ok: false, items: [], people: 0, updatedAt: null, error };
    const all = await store.get(null);
    const sent = all.shareSent || {};
    const items = [];
    for (const v of shared.videos) {
      const own = all[cacheKey(v.id)];
      if (own && own.user && !(own.score >= S.GOOD)) continue; // you hid it or marked it down
      if (v.channel && all[blockKey(v.channel)]) continue;
      const watch = all[L.watchKey(v.id)];
      items.push(S.item(v, { lib: all[L.libKey(v.id)], own: own && own.user ? F.capScore(own) : null, watch, watchedFraction: L.watchedFraction(watch), sentByYou: !!sent[v.id] && sent[v.id] !== LOW }));
    }
    return { ok: true, items, people: shared.people, updatedAt: shared.at, error };
  }

  BYT_ACCOUNT.listen((msg) => {
    sendIfDue();
    if (!msg) return undefined;
    if (msg.type === "shareStatus") return shareStatus();
    if (msg.type === "sharePreview") return sharePreview();
    if (msg.type === "shareSet") return shareSet(msg);
    if (msg.type === "shareJoin") return join(msg.code);
    if (msg.type === "shareDelete") return shareDelete();
    if (msg.type === "sharedVideos") return sharedVideos(msg);
    return undefined;
  });
})();
