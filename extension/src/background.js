/* global BYT_FILTER, BYT_QUICK, browser */
// Talks to Ollama on this computer. Content scripts send batches of videos,
// we answer with a score for each, and remember scores so a video is only
// ever rated once.

const F = BYT_FILTER;
const BATCH = 12;
const TIMEOUT_MS = 90000;
const CACHE_LIMIT = 5000;
// Bump when the prompt or answer format changes, so old scores are redone.
const SCORE_VERSION = 6;
const cacheKey = (id) => `s${SCORE_VERSION}:${id}`;
const isScoreKey = (k) => /^(v|s\d+|ch\d*):/.test(k);
const isCurrentKey = (k) => k.startsWith(`s${SCORE_VERSION}:`) || k.startsWith(`ch${SCORE_VERSION}:`);
const LOG_LIMIT = 300;

// ---------- Log ----------
// Every request to the model, its timings and its result go into a log
// that the "Log" page shows and can save as a file, so problems can be
// diagnosed without the browser's developer tools.
let logEntries = [];
let logLoaded = browser.storage.local.get({ log: [] }).then(({ log }) => {
  logEntries = Array.isArray(log) ? log : [];
});
let logSaveTimer = null;

function log(entry) {
  logEntries.push({ at: new Date().toISOString(), ...entry });
  if (logEntries.length > LOG_LIMIT) logEntries = logEntries.slice(-LOG_LIMIT);
  if (!logSaveTimer) {
    logSaveTimer = setTimeout(() => {
      logSaveTimer = null;
      browser.storage.local.set({ log: logEntries });
    }, 1000);
  }
}

const ms = (ns) => (typeof ns === "number" ? Math.round(ns / 1e6) : null);

// Ollama refuses requests whose Origin it does not know, and a Firefox
// extension's origin is a random moz-extension:// address. Dropping the
// header for requests to Ollama avoids having to configure Ollama.
async function installOriginRule() {
  if (!browser.declarativeNetRequest) return;
  try {
    await browser.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [1],
      addRules: [
        {
          id: 1,
          priority: 1,
          action: {
            type: "modifyHeaders",
            requestHeaders: [{ header: "origin", operation: "remove" }],
          },
          condition: {
            requestDomains: ["localhost", "127.0.0.1"],
            resourceTypes: ["xmlhttprequest"],
          },
        },
      ],
    });
  } catch (e) {
    console.warn("Better YouTube: could not install Origin rule", e);
  }
}
installOriginRule();

async function getModel() {
  const { model } = await browser.storage.sync.get({ model: F.DEFAULT_MODEL });
  return model || F.DEFAULT_MODEL;
}

async function readCache(ids) {
  const keys = ids.map(cacheKey);
  const found = await browser.storage.local.get(keys);
  const out = {};
  for (const id of ids) if (found[cacheKey(id)]) out[id] = found[cacheKey(id)];
  return out;
}

async function writeCache(verdicts) {
  const entries = {};
  const now = Date.now();
  for (const [id, v] of Object.entries(verdicts)) entries[cacheKey(id)] = { ...v, t: now };
  await browser.storage.local.set(entries);
}

// ---------- Channel shortcut ----------
// Many recommendations come from channels you've seen before. Once a
// channel has 5+ AI scores that barely differ, new videos from it get the
// channel's average straight away, without asking the model.
const CHANNEL_MIN = 5;
const CHANNEL_MAX_SPREAD = 1;
const channelKey = (name) => `ch${SCORE_VERSION}:${name.trim().toLowerCase()}`;

async function channelGuesses(videos) {
  const named = videos.filter((v) => v.channel && v.channel.trim());
  if (!named.length) return {};
  const stats = await browser.storage.local.get(named.map((v) => channelKey(v.channel)));
  const out = {};
  for (const v of named) {
    const s = stats[channelKey(v.channel)];
    if (!s || s.n < CHANNEL_MIN) continue;
    const mean = s.sum / s.n;
    const spread = Math.sqrt(Math.max(0, s.sumSq / s.n - mean * mean));
    if (spread <= CHANNEL_MAX_SPREAD) out[v.id] = { score: Math.round(mean), fromChannel: true };
  }
  return out;
}

async function recordChannelScores(videos, verdicts) {
  const byChannel = {};
  for (const v of videos) {
    if (!v.channel || !v.channel.trim() || !verdicts[v.id] || verdicts[v.id].music) continue;
    (byChannel[channelKey(v.channel)] ||= []).push(verdicts[v.id].score);
  }
  const keys = Object.keys(byChannel);
  if (!keys.length) return;
  const stats = await browser.storage.local.get(keys);
  const updated = {};
  for (const k of keys) {
    const s = stats[k] || { n: 0, sum: 0, sumSq: 0 };
    for (const score of byChannel[k]) {
      s.n++;
      s.sum += score;
      s.sumSq += score * score;
    }
    updated[k] = s;
  }
  await browser.storage.local.set(updated);
}

let lastTrim = 0;
async function trimCache() {
  // Reading every stored key is slow with thousands of scores: do it at
  // most every 10 minutes, not on every request.
  if (Date.now() - lastTrim < 10 * 60 * 1000) return;
  lastTrim = Date.now();
  const all = await browser.storage.local.get(null);
  // Drop scores from older prompt versions, then the oldest beyond the limit.
  const stale = Object.keys(all).filter((k) => isScoreKey(k) && !isCurrentKey(k));
  if (stale.length) await browser.storage.local.remove(stale);
  const keys = Object.keys(all).filter((k) => k.startsWith(`s${SCORE_VERSION}:`));
  if (keys.length <= CACHE_LIMIT) return;
  keys.sort((a, b) => (all[a].t || 0) - (all[b].t || 0));
  await browser.storage.local.remove(keys.slice(0, keys.length - CACHE_LIMIT));
}

// Up to 10 of the viewer's latest corrections, balanced between keep and
// junk, go into the prompt as examples.
const MAX_EXAMPLES = 10;
let correctionsMemo = null;
async function recentCorrections() {
  if (!correctionsMemo) correctionsMemo = loadCorrections();
  return correctionsMemo;
}
async function loadCorrections() {
  const all = await browser.storage.local.get(null);
  const items = Object.keys(all)
    .filter((k) => k.startsWith("fb:"))
    .map((k) => all[k])
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const good = items.filter((c) => c.vote === "good").slice(0, MAX_EXAMPLES / 2);
  const junk = items.filter((c) => c.vote === "junk").slice(0, MAX_EXAMPLES / 2);
  return [...good, ...junk];
}

async function askOllama(videos, model, queuedAt = Date.now(), corrections = null, kind = "scored") {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  const started = Date.now();
  try {
    const res = await fetch(`${F.OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(F.buildRequest(videos, model, corrections || (await recentCorrections()))),
      signal: abort.signal,
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 120);
      throw new Error(`Ollama answered ${res.status} ${detail}`);
    }
    const body = await res.json();
    const verdicts = F.parseResponse(videos, body);
    const raw = String((body.message && body.message.content) || "");
    log({
      type: Object.keys(verdicts).length ? kind : "unreadable",
      model,
      videos: videos.length,
      queueMs: started - queuedAt,
      totalMs: Date.now() - started,
      ollamaLoadMs: ms(body.load_duration),
      promptTokens: body.prompt_eval_count,
      promptMs: ms(body.prompt_eval_duration),
      outputTokens: body.eval_count,
      outputMs: ms(body.eval_duration),
      tokensPerSecond:
        body.eval_count && body.eval_duration
          ? Math.round((body.eval_count / body.eval_duration) * 1e9 * 10) / 10
          : null,
      thinking: body.message && body.message.thinking ? body.message.thinking.slice(0, 200) : undefined,
      raw: raw.slice(0, 300),
      results: videos.map((v) => ({
        title: v.title,
        channel: v.channel,
        duration: v.duration,
        meta: v.meta,
        category: v.category,
        why: v.category ? `with video page: ${v.category}` : undefined,
        score: verdicts[v.id] ? (verdicts[v.id].music ? "🎵" : verdicts[v.id].score) : null,
      })),
    });
    if (!Object.keys(verdicts).length) {
      throw new Error(`the model's answer couldn't be read: "${raw.slice(0, 60)}"`);
    }
    return verdicts;
  } catch (e) {
    if (!/couldn't be read/.test(String(e.message))) {
      log({ type: "error", model, videos: videos.length, totalMs: Date.now() - started, error: String(e.message || e) });
    }
    if (e.name === "AbortError") {
      throw new Error(`no answer from ${model} after ${TIMEOUT_MS / 1000} s`);
    }
    if (e instanceof TypeError) {
      throw new Error("can't reach Ollama on this computer (is it running?)");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// One request to Ollama at a time: a laptop runs one model call fastest
// when it isn't competing with others.
// One request to Ollama at a time (a laptop runs one model call fastest
// when it isn't competing), newest first: the videos you are looking at
// now matter more than the ones you scrolled past.
const waiting = [];
let running = false;
function enqueue(task) {
  return new Promise((resolve, reject) => {
    waiting.push({ task, resolve, reject });
    pump();
  });
}
async function pump() {
  if (running) return;
  const next = waiting.pop();
  if (!next) return;
  running = true;
  try {
    next.resolve(await next.task());
  } catch (e) {
    next.reject(e);
  } finally {
    running = false;
    pump();
  }
}

let lastError = null;

// The video's own page has what the card doesn't: the full description,
// the uploader's tags and YouTube's category. Fetched only for videos the
// model is about to hide, one at a time, with your normal YouTube session.
const PAGE_TIMEOUT_MS = 8000;
async function fetchVideoPage(id) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), PAGE_TIMEOUT_MS);
  try {
    const res = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(id)}`, {
      credentials: "include",
      signal: abort.signal,
    });
    if (!res.ok) return null;
    const details = F.parseWatchPage(await res.text());
    return details.description || details.category || details.tags.length ? details : null;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Second opinion before hiding. A small model's score for one video swings
// with the other videos in its batch (the same video got 1 in one batch
// and 6 in another). So every video the first answer would hide is asked
// about again on its own, and the two scores are averaged. When the two
// disagree, the average usually lands in "keep": doubt means show.
async function scoreBatch(batch, model, strictness, queuedAt = Date.now()) {
  const first = await enqueue(() => askOllama(batch, model, queuedAt));
  const level = F.STRICTNESS[strictness] || F.STRICTNESS.balanced;
  for (const v of batch) {
    const a = first[v.id];
    if (!a || a.music || a.score >= level.threshold) continue;
    const page = v.id.startsWith("bench") ? null : await fetchVideoPage(v.id);
    if (page && page.category === "Music") {
      first[v.id] = { ...F.MUSIC, first: a.score, category: "Music" };
      continue;
    }
    const full = page ? { ...v, description: page.description || v.description, category: page.category, tags: page.tags } : v;
    try {
      const solo = await enqueue(() => askOllama([full], model, Date.now(), null, "second-opinion"));
      if (solo[v.id]) {
        const b = solo[v.id].score;
        first[v.id] = solo[v.id].music
          ? { ...F.MUSIC, first: a.score }
          : { score: Math.round((a.score + b) / 2), first: a.score, second: b, page: !!page };
      }
    } catch (e) {
      break; // keep the first answer
    }
  }
  return first;
}

async function getStrictness() {
  const { strictness } = await browser.storage.sync.get({ strictness: "balanced" });
  return strictness;
}

// ---------- Quick first pass ----------
// Rules plus a word model that learns from every AI score and correction.
// See quick.js. Its answers are shown at once and replaced by the AI later.
const Q = BYT_QUICK;
const QUICK_VERSION = 4; // bump to make the word model start over
let quickModel = null;
let quickSaveTimer = null;
const quickLoaded = browser.storage.local.get({ quick: null }).then(async ({ quick }) => {
  if (quick && quick.docs && quick.version === QUICK_VERSION) {
    quickModel = quick;
    return;
  }
  // First run: start from the hand-labelled benchmark videos.
  quickModel = { ...Q.emptyModel(), version: QUICK_VERSION };
  try {
    const res = await fetch(browser.runtime.getURL("bench/benchmark.json"));
    const { videos } = await res.json();
    for (const v of videos) Q.train(quickModel, v, v.label === "keep" ? "good" : "junk");
  } catch (e) {
    console.warn("Better YouTube: no seed data for the quick model", e);
  }
  saveQuick();
});

function saveQuick() {
  if (quickSaveTimer) return;
  quickSaveTimer = setTimeout(() => {
    quickSaveTimer = null;
    Q.prune(quickModel);
    browser.storage.local.set({ quick: quickModel });
  }, 5000);
}

async function learn(videos, verdicts, weight = 1) {
  await quickLoaded;
  for (const v of videos) {
    const verdict = verdicts[v.id];
    const label = verdict && !verdict.music && (verdict.user || Q.labelForScore(verdict.score));
    if (label) Q.train(quickModel, v, label, weight);
  }
  saveQuick();
}

// Instant answers for a page's videos: saved scores, the channel shortcut,
// then the quick pass. Never waits for the AI model.
async function lookup(videos) {
  const unique = [...new Map(videos.map((v) => [v.id, v])).values()];
  const known = await readCache(unique.map((v) => v.id));
  let rest = unique.filter((v) => !known[v.id]);
  const guessed = await channelGuesses(rest);
  if (Object.keys(guessed).length) {
    Object.assign(known, guessed);
    await writeCache(guessed);
    rest = rest.filter((v) => !guessed[v.id]);
  }
  await quickLoaded;
  const quick = {};
  for (const v of rest) {
    const q = Q.quickVerdict(quickModel, v);
    if (q) quick[v.id] = q;
  }
  const counts = { rule: 0, words: 0 };
  for (const [id, q] of Object.entries(quick)) {
    counts[q.quick || "rule"]++;
    if (!q.quick) {
      known[id] = q; // final, e.g. music mixes
      delete quick[id];
    }
  }
  if (counts.rule || counts.words) {
    log({
      type: "quick",
      videos: unique.length,
      saved: unique.length - rest.length,
      rule: counts.rule,
      words: counts.words,
      results: rest
        .filter((v) => quick[v.id] || (known[v.id] && known[v.id].rule))
        .map((v) => {
          const q = quick[v.id] || known[v.id];
          return { title: v.title, channel: v.channel, duration: v.duration, score: q.music ? "🎵" : q.score, why: q.reason || q.rule };
        }),
    });
  }
  return { verdicts: known, quick };
}

async function classify(videos) {
  const unique = [...new Map(videos.map((v) => [v.id, v])).values()];
  const known = await readCache(unique.map((v) => v.id));
  let todo = unique.filter((v) => !known[v.id]);
  const guessed = await channelGuesses(todo);
  if (Object.keys(guessed).length) {
    Object.assign(known, guessed);
    await writeCache(guessed);
    log({ type: "channel", videos: Object.keys(guessed).length });
    todo = todo.filter((v) => !guessed[v.id]);
  }
  const model = await getModel();
  const strictness = await getStrictness();
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    try {
      const queuedAt = Date.now();
      const fresh = await scoreBatch(batch, model, strictness, queuedAt);
      Object.assign(known, fresh);
      await writeCache(fresh);
      await recordChannelScores(batch, fresh);
      learn(batch, fresh);
      lastError = null;
    } catch (e) {
      lastError = String(e.message || e);
      break;
    }
  }
  trimCache();
  return { verdicts: known, error: lastError };
}

// ---------- Benchmark ----------
// Runs the hand-labelled set through one or more models, without the score
// cache, and logs accuracy and speed, so models and prompts can be compared
// on equal terms.
let benchmarkRunning = false;

async function benchmark(models, strictness) {
  if (benchmarkRunning) return { error: "a benchmark is already running" };
  benchmarkRunning = true;
  try {
    const res = await fetch(browser.runtime.getURL("bench/benchmark.json"));
    const { videos } = await res.json();
    const items = videos.map((v, i) => ({ ...v, id: `bench${i}` }));
    const results = [];
    for (const model of models) {
      log({ type: "benchmark-start", model, videos: items.length });
      const scores = {};
      const started = Date.now();
      let failure = null;
      // Same pipeline as on the page: rules first (not the word model,
      // which was seeded from these very videos), then the AI for the rest.
      let byRule = 0;
      items.forEach((v, i) => {
        const q = Q.quickVerdict(null, v);
        if (q) {
          scores[i] = q.score;
          byRule++;
        }
      });
      const forAI = items.map((v, i) => ({ ...v, index: i })).filter((v) => scores[v.index] === undefined);
      for (let i = 0; i < forAI.length; i += BATCH) {
        const batch = forAI.slice(i, i + BATCH);
        try {
          const verdicts = await scoreBatch(batch, model, strictness);
          batch.forEach((v) => {
            if (verdicts[v.id]) scores[v.index] = verdicts[v.id].score;
          });
        } catch (e) {
          failure = String(e.message || e);
          break;
        }
      }
      const summary = F.summarizeBenchmark(videos, scores, strictness);
      const entry = {
        type: "benchmark",
        model,
        strictness,
        videos: items.length,
        totalMs: Date.now() - started,
        msPerVideo: Math.round((Date.now() - started) / items.length),
        error: failure,
        byRule,
        ...summary,
      };
      log(entry);
      results.push(entry);
    }
    return { results };
  } finally {
    benchmarkRunning = false;
  }
}

// ---------- Your corrections ----------
// A thumbs up/down on a video overrides its score at once and is kept,
// with the AI's original score, as labelled data for tuning the prompt
// and for the shared database later.
const USER_SCORE = { good: 8, junk: 1 };

async function feedback(video, vote, aiScore) {
  if (!video || !video.id || !(vote in USER_SCORE)) return { error: "bad feedback" };
  const verdict = { score: USER_SCORE[vote], user: vote, aiScore };
  await writeCache({ [video.id]: verdict });
  await browser.storage.local.set({
    [`fb:${video.id}`]: { ...video, vote, aiScore, at: new Date().toISOString() },
  });
  correctionsMemo = null;
  learn([video], { [video.id]: verdict }, 5);
  log({ type: "feedback", vote, aiScore, title: video.title, channel: video.channel });
  return { verdict };
}

async function status() {
  const model = await getModel();
  try {
    const res = await fetch(`${F.OLLAMA_URL}/api/tags`);
    if (res.status === 403) return { ok: false, problem: "origin", model };
    if (!res.ok) return { ok: false, problem: "ollama", model };
    const { models = [] } = await res.json();
    const names = models.map((m) => m.name);
    const has = names.some((n) => n === model || n === `${model}:latest`);
    return { ok: has, problem: has ? null : "model", model, installed: names };
  } catch (e) {
    return { ok: false, problem: "offline", model };
  }
}

browser.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "lookup") return lookup(msg.videos || []);
  if (msg && msg.type === "classify") return classify(msg.videos || []);
  if (msg && msg.type === "status") return status();
  if (msg && msg.type === "clearCache") {
    return browser.storage.local.get(null).then(async (all) => {
      await browser.storage.local.remove(Object.keys(all).filter(isScoreKey));
      log({ type: "cache-cleared" });
      return { ok: true };
    });
  }
  if (msg && msg.type === "benchmark") {
    return browser.storage.sync
      .get({ strictness: "balanced" })
      .then(({ strictness }) => benchmark(msg.models || [], strictness));
  }
  if (msg && msg.type === "feedback") return feedback(msg.video, msg.vote, msg.aiScore);
  if (msg && msg.type === "getLog") {
    return Promise.all([logLoaded, browser.storage.local.get(null)]).then(([, all]) => ({
      entries: logEntries,
      corrections: Object.keys(all)
        .filter((k) => k.startsWith("fb:"))
        .map((k) => all[k]),
      version: browser.runtime.getManifest().version,
    }));
  }
  if (msg && msg.type === "clearLog") {
    logEntries = [];
    return browser.storage.local.set({ log: [] }).then(() => ({ ok: true }));
  }
  return undefined;
});
