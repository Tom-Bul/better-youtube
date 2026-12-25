/* global BYT_ACCOUNT, BYT_FILTER, BYT_QUICK, BYT_LIBRARY, BYT_MUSICKIND, BYT_DEEPER, browser */
// Talks to Ollama on this computer. Content scripts send batches of videos,
// we answer with a score for each, and remember scores so a video is only
// ever rated once.

const F = BYT_FILTER;
// This account's part of storage.local (account.js). Never use
// browser.storage.local here: that's everyone's.
const store = BYT_ACCOUNT.store;
const L = BYT_LIBRARY;
const MK = BYT_MUSICKIND;
const D = BYT_DEEPER;
const BATCH = 12;
const TIMEOUT_MS = 90000;
// Room for the home page's library: about 30,000 videos, a few MB.
const CACHE_LIMIT = 30000;
const SCORE_VERSION = F.SCORE_VERSION;
const cacheKey = F.scoreKey;
const isScoreKey = (k) => /^(v|s\d+|ch\d*):/.test(k);
const isCurrentKey = (k) => k.startsWith(`s${SCORE_VERSION}:`) || k.startsWith(`ch${CHANNEL_VERSION}:`);
const LOG_LIMIT = 300;

// ---------- Log ----------
// Every request to the model, its timings and its result go into a log
// that the "Log" page shows and can save as a file, so problems can be
// diagnosed without the browser's developer tools.
let logEntries = [];
// Entries written while the saved log was still loading (right as the
// background wakes) are kept after it, not lost.
let logLoaded = store.get({ log: [] }).then(({ log }) => {
  logEntries = [...(Array.isArray(log) ? log : []), ...logEntries].slice(-LOG_LIMIT);
});
let logSaveTimer = null;

// Sprout's own errors, here and on its pages (src/errors.js), go into the
// log too, so a problem can be traced from a saved log file.
if (typeof self !== "undefined" && self.addEventListener) {
  self.addEventListener("error", (e) => log({ type: "bug", where: "background", message: String(e.message).slice(0, 300), stack: String((e.error && e.error.stack) || "").slice(0, 600) }));
  self.addEventListener("unhandledrejection", (e) => {
    const r = e.reason;
    log({ type: "bug", where: "background", message: String((r && r.message) || r).slice(0, 300), stack: String((r && r.stack) || "").slice(0, 600) });
  });
}
if (browser.runtime.onStartup) {
  browser.runtime.onStartup.addListener(() => log({ type: "browser-started", version: browser.runtime.getManifest().version }));
}

function log(entry) {
  logEntries.push({ at: new Date().toISOString(), ...entry });
  if (logEntries.length > LOG_LIMIT) logEntries = logEntries.slice(-LOG_LIMIT);
  if (!logSaveTimer) {
    logSaveTimer = setTimeout(() => {
      logSaveTimer = null;
      store.set({ log: logEntries });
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
      removeRuleIds: [1, 2],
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

// All saved scores are kept in memory too, so answering "what do we
// already know about these 30 videos" never waits on storage.
let memory = new Map();
// Many songs are named like a lesson ("What Makes You Beautiful", "Learning
// to Fly"). An official video, a lyric video or an artist's own music channel
// is a song whatever the title says.
const lessonTitle = (v) => F.lesson(v.title) && !(Q.quickVerdict(null, v) || {}).music;
// Everything saved, read once at the start for all that needs it then. With
// 30,000 videos one read takes seconds, and it used to be five in a row.
let firstRead = store.get(null);
let oldScores = false; // some are from an older version of the scoring
const memoryLoaded = firstRead.then((all) => {
  const prefix = `s${SCORE_VERSION}:`;
  for (const [k, v] of Object.entries(all)) {
    if (k.startsWith(prefix)) memory.set(k.slice(prefix.length), v);
    else if (isScoreKey(k) && !isCurrentKey(k)) oldScores = true;
  }
  // Lessons that were saved as music, because YouTube files them there.
  const back = {};
  for (const [k, rec] of Object.entries(all)) {
    if (!k.startsWith(L.LIB) || !rec) continue;
    const id = k.slice(L.LIB.length);
    const lesson = F.lessonBack(memory.get(id), rec.title);
    if (lesson && lessonTitle(rec)) memory.set(id, (back[prefix + id] = lesson));
    if (rec.channel) countChannelMusic(rec.channel, memory.get(id));
  }
  // Not waited for: scores in memory are right, also when the disk is full.
  if (Object.keys(back).length) store.set(back).catch((e) => console.warn("lessons", e));
});

// Channels that post almost only music (from the videos scored so far):
// their new videos are taken for music at once, without the AI, so they
// are out of the feed before you scroll to them.
const channelMusic = new Map(); // lowercase channel -> { music, n }
const MUSIC_CHANNEL_MIN = 2;
const MUSIC_CHANNEL_SHARE = 0.8;
function countChannelMusic(channel, verdict) {
  const name = String(channel || "").trim().toLowerCase();
  if (!name || !verdict || verdict.quick || (verdict.rule && verdict.rule !== "music")) return;
  const c = channelMusic.get(name) || { music: 0, n: 0 };
  c.n++;
  if (verdict.music || verdict.kind === "music") c.music++;
  channelMusic.set(name, c);
}
function musicChannel(channel) {
  const c = channelMusic.get(String(channel || "").trim().toLowerCase());
  return !!c && c.n >= MUSIC_CHANNEL_MIN && c.music / c.n >= MUSIC_CHANNEL_SHARE;
}

// A lesson is worth asking about, also on such a channel.
const channelRule = (v) => (musicChannel(v.channel) && !lessonTitle(v) ? { score: 5, music: true, kind: "music", rule: "music channel" } : null);

// Music by its title or channel alone. This answer is never saved, so
// whatever needs a video's verdict outside a list has to ask for it here.
function musicByRule(v) {
  const q = channelRule(v) || Q.quickVerdict(null, v);
  return q && q.music ? q : null;
}

async function readCache(ids) {
  await memoryLoaded;
  const out = {};
  for (const id of ids) if (memory.has(id)) out[id] = memory.get(id);
  return out;
}

// Splits saved scores into final ones and ones another model gave, which
// are shown as provisional until the current model has had its say.
async function readScores(ids, model) {
  const known = {};
  const old = {};
  for (const [id, saved] of Object.entries(await readCache(ids))) {
    const v = F.forModel(saved, model);
    (v.quick ? old : known)[id] = v;
  }
  return { known, old };
}

// Notes on each score which model gave it, so a later switch to another
// model can tell old scores from new ones.
// With each one's title, which tells an essay about a film from a review.
const stamp = (verdicts, model, videos) => {
  const titles = new Map(videos.map((v) => [v.id, v.title]));
  return Object.fromEntries(Object.entries(verdicts).map(([id, v]) => [id, F.judged({ ...v, model, pv: F.PROMPT_VERSION }, titles.get(id))]));
};

async function writeCache(verdicts) {
  await memoryLoaded;
  const entries = {};
  const now = Date.now();
  for (const [id, v] of Object.entries(verdicts)) {
    const saved = { ...v, t: now };
    delete saved.checking; // only a page's "being checked" pulse, never saved
    entries[cacheKey(id)] = saved;
    memory.set(id, saved);
  }
  await store.set(entries);
}

// ---------- Library ----------
// Remembers every video YouTube shows you (title, channel, length, views,
// age, where you saw it) and how much of each you watch, for the home
// page. It all stays in this browser on your Mac. Writes are queued so
// sightings arriving together don't overwrite each other.
let libraryWrites = Promise.resolve();
function libraryWrite(job) {
  libraryWrites = libraryWrites.then(job).catch((e) => console.warn("library", e));
  return libraryWrites;
}

function rememberSeen(videos, where) {
  const named = videos.filter((v) => v && v.id && v.title);
  if (!named.length) return Promise.resolve();
  return libraryWrite(async () => {
    const keys = named.map((v) => L.libKey(v.id));
    const saved = await store.get(keys);
    const now = Date.now();
    const out = {};
    for (const v of named) {
      const k = L.libKey(v.id);
      out[k] = L.mergeSeen(out[k] || saved[k], v, where, now);
    }
    await store.set(out);
  });
}

function rememberWatch(report) {
  if (!report || !report.id) return Promise.resolve({ ok: false });
  return libraryWrite(async () => {
    const k = L.watchKey(report.id);
    const saved = (await store.get([k]))[k];
    const record = L.mergeWatch(saved, report);
    await store.set({ [k]: record });
    // A video opened straight from a link was never seen on a card.
    if (report.title) {
      const lk = L.libKey(report.id);
      const seen = (await store.get([lk]))[lk];
      const card = { id: report.id, title: report.title, channel: report.channel, duration: report.durationText };
      if (!seen) await store.set({ [lk]: L.mergeSeen(null, card, "direct") });
    }
  }).then(() => ({ ok: true }));
}

// YouTube's own tags and category, from a full check's page fetch.
function rememberPage(id, page) {
  return libraryWrite(async () => {
    const k = L.libKey(id);
    const rec = (await store.get([k]))[k];
    if (!rec) return;
    await store.set({
      [k]: { ...rec, category: page.category || rec.category, tags: (page.tags || []).slice(0, 12) },
    });
  });
}

// Suggested goals: themes of the good videos (score 6+ or your 👍), most
// shared first. Each video counts 1, more if you opened it (+1), watched
// it (+2) or liked it (+2), so what you actually choose outweighs what
// YouTube happens to show. Every theme is kept and returned.
async function themes() {
  const items = await libraryItems();
  if (!libCache.themes || !libCache.live) libCache.themes = L.rankThemes(items);
  return { themes: libCache.themes };
}

// The home page's data: remembered videos joined with their score and
// watch record. opts: see BYT_LIBRARY.query. The videos stay in memory, and
// storage.onChanged says what's new in them. Reading them all again after
// every new score took most of the time with thousands of videos.
const MUSIC_KIND = "mk:"; // mk:<id>: the kind of music Scout named (see nameMusic)
const LIBRARY_PARTS = { rec: L.LIB, watch: L.WATCH, named: MUSIC_KIND, verdict: `s${SCORE_VERSION}:` };
const libCache = { parts: null, made: new Map(), items: null, themes: null, live: false };
function libraryChanged(key, value) {
  for (const [part, prefix] of Object.entries(LIBRARY_PARTS)) {
    if (!key.startsWith(prefix)) continue;
    const id = key.slice(prefix.length);
    if (value === undefined) libCache.parts[part].delete(id);
    else libCache.parts[part].set(id, value);
    libCache.made.delete(id);
    libCache.items = libCache.themes = null;
    return;
  }
}
const libraryRead = (all) => {
  libCache.parts = { rec: new Map(), watch: new Map(), named: new Map(), verdict: new Map() };
  libCache.made.clear();
  for (const [k, v] of Object.entries(all)) libraryChanged(k, v);
};
// What changes while the first read is under way comes after it.
const libraryReady = firstRead.then(libraryRead);
libCache.live = BYT_ACCOUNT.onChanged((changes) => {
  const apply = () => Object.entries(changes).forEach(([k, c]) => libraryChanged(k, c.newValue));
  if (libCache.parts) apply();
  else libraryReady.then(apply, () => {});
});
async function libraryItems() {
  await libraryWrites;
  await libraryReady.catch(() => {});
  if (!libCache.live || !libCache.parts) libraryRead(await store.get(null));
  const { rec, watch, named, verdict } = libCache.parts;
  if (!libCache.items) {
    libCache.items = [...rec].map(([id, r]) => {
      let it = libCache.made.get(id);
      if (!it) {
        const w = watch.get(id) || null;
        const music = named.get(id);
        it = { ...r, verdict: F.capScore(verdict.get(id) || null), watch: w, watchedFraction: L.watchedFraction(w), ...(music && music.kind ? { musicKind: music.kind } : {}) };
        libCache.made.set(id, it);
      }
      return it;
    });
  }
  return libCache.items;
}
async function library(opts = {}) {
  return L.query([...(await libraryItems())], opts);
}

const whereFrom = (url) => {
  try {
    return L.whereFromPath(new URL(url).pathname);
  } catch (e) {
    return "other";
  }
};

// A model's answer never replaces your own mark, and the fast model never
// replaces the bigger model's. Used for every write of a model's answer:
// you may adjust a video, or the review may finish, while a batch with it
// is still waiting. Returns what is now saved for each id.
const protectedVerdict = (v, bigModel) => !!v && (!!v.user || (!bigModel && !!v.refined));
async function writeModelResults(verdicts, { bigModel = false } = {}) {
  await memoryLoaded;
  const allowed = {};
  const now = {};
  for (const [id, v] of Object.entries(verdicts)) {
    const cur = memory.get(id);
    if (protectedVerdict(cur, bigModel)) now[id] = cur;
    else allowed[id] = now[id] = v;
  }
  if (Object.keys(allowed).length) await writeCache(allowed);
  return now;
}

// ---------- Channel shortcut ----------
// Many recommendations come from channels you've seen before. Once a
// channel has 5+ AI scores that barely differ, new videos from it get the
// channel's average straight away, without asking the model. Never a
// score that would hide them: five wrong junk calls would hide the channel
// for good, and no AI would ever look at it again.
const CHANNEL_MIN = 5;
const CHANNEL_MAX_SPREAD = 1;
// Averages are kept per model. The original model's keys carry no model
// name, so the history from before 0.8.1 still counts.
// Channel averages restarted with kinds (0.9.0): numbers from the old 0-10
// answers don't mean the same thing.
const CHANNEL_VERSION = 7;
const channelKey = (name, model) =>
  `ch${CHANNEL_VERSION}:${model === F.LEGACY_MODEL ? "" : `${model}|`}${name.trim().toLowerCase()}`;

async function channelGuesses(videos, model) {
  const named = videos.filter((v) => v.channel && v.channel.trim());
  if (!named.length) return {};
  const stats = await store.get(named.map((v) => channelKey(v.channel, model)));
  const strictness = await getStrictness();
  const hides = (score) => F.shouldHide({ score }) || F.shouldHide({ score }, strictness);
  const out = {};
  for (const v of named) {
    const s = stats[channelKey(v.channel, model)];
    if (!s || s.n < CHANNEL_MIN) continue;
    const mean = s.sum / s.n;
    const spread = Math.sqrt(Math.max(0, s.sumSq / s.n - mean * mean));
    if (spread <= CHANNEL_MAX_SPREAD && !hides(Math.round(mean))) out[v.id] = { score: Math.round(mean), fromChannel: true, model };
  }
  return out;
}

async function recordChannelScores(videos, verdicts, model) {
  const byChannel = {};
  for (const v of videos) {
    if (v.channel && verdicts[v.id]) countChannelMusic(v.channel, verdicts[v.id]);
    if (!v.channel || !v.channel.trim() || !verdicts[v.id] || verdicts[v.id].music) continue;
    (byChannel[channelKey(v.channel, model)] ||= []).push(verdicts[v.id].score);
  }
  const keys = Object.keys(byChannel);
  if (!keys.length) return;
  const stats = await store.get(keys);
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
  await store.set(updated);
}

let lastTrim = 0;
async function trimCache() {
  // Reading every stored key is slow with thousands of scores: do it at
  // most every 10 minutes, not on every request.
  if (Date.now() - lastTrim < 10 * 60 * 1000) return;
  lastTrim = Date.now();
  // And only when there's something to forget.
  await memoryLoaded;
  await libraryReady;
  if (!oldScores && memory.size <= CACHE_LIMIT && libCache.parts.rec.size <= CACHE_LIMIT) return;
  oldScores = false;
  const all = await store.get(null);
  // Drop scores from older prompt versions, then the oldest beyond the limit.
  const stale = Object.keys(all).filter((k) => isScoreKey(k) && !isCurrentKey(k));
  // Your marks and the bigger model's scores outlive a new prompt version.
  const carried = {};
  for (const k of stale) {
    const m = k.match(/^s\d+:(.+)$/);
    const v = all[k];
    if (m && v && (v.user || v.refined) && !all[cacheKey(m[1])]) carried[m[1]] = v;
  }
  if (Object.keys(carried).length) await writeCache(carried);
  if (stale.length) await store.remove(stale);
  const seen = Object.keys(all).filter((k) => k.startsWith(L.LIB));
  if (seen.length > CACHE_LIMIT) {
    // Forget the videos seen longest ago, never ones you opened or marked.
    seen.sort((a, b) => (all[a].lastSeen || 0) - (all[b].lastSeen || 0));
    const yours = (id) => all[L.watchKey(id)] || all[`fb:${id}`] || (all[cacheKey(id)] || {}).user;
    const old = seen.slice(0, seen.length - CACHE_LIMIT).filter((k) => !yours(k.slice(L.LIB.length)));
    await store.remove([...old, ...old.map((k) => WORDS + k.slice(L.LIB.length))]);
  }
  const keys = Object.keys(all).filter((k) => k.startsWith(`s${SCORE_VERSION}:`) && !(all[k] && (all[k].user || all[k].refined)));
  if (keys.length <= CACHE_LIMIT) return;
  keys.sort((a, b) => (all[a].t || 0) - (all[b].t || 0));
  const dropped = keys.slice(0, keys.length - CACHE_LIMIT);
  await store.remove(dropped);
  for (const k of dropped) memory.delete(k.slice(`s${SCORE_VERSION}:`.length));
}

// Up to 10 of the viewer's latest corrections, balanced between keep and
// junk, go into the prompt as examples.
const MAX_EXAMPLES = 10;
let correctionsMemo = firstRead.then(correctionsIn).catch(() => (correctionsMemo = null) || []);
async function recentCorrections() {
  if (!correctionsMemo) correctionsMemo = store.get(null).then(correctionsIn);
  return correctionsMemo;
}
function correctionsIn(all) {
  const items = Object.keys(all)
    .filter((k) => k.startsWith("fb:"))
    .map((k) => all[k])
    .filter((c) => c && c.kind !== "music") // kept to restore them; nothing to learn from
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  // The kinds you picked yourself first: they're the clearest examples.
  const kinds = items.filter((c) => c.kind).slice(0, MAX_EXAMPLES / 2);
  const rest = MAX_EXAMPLES - kinds.length;
  const good = items.filter((c) => !c.kind && c.vote === "good").slice(0, Math.ceil(rest / 2));
  const junk = items.filter((c) => !c.kind && c.vote === "junk").slice(0, Math.floor(rest / 2));
  return [...kinds, ...good, ...junk];
}

// Aborts when either does, also when one already has.
const eitherSignal = (a, b) => (b ? AbortSignal.any([a, b]) : a);

// opts: queuedAt (for the log), kind (log label), deep (full-check
// prompt), images (base64 thumbnails), signal (to cancel a full check when
// on-screen videos need the model).
// Only one model in memory at a time: the fast and the bigger model
// together don't fit next to a browser in 16 GB, and the Mac froze.
let loadedModel = null;
async function useModel(model) {
  if (loadedModel && loadedModel !== model) {
    const old = loadedModel;
    try {
      await fetch(`${F.OLLAMA_URL}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: old, keep_alive: 0 }),
      });
    } catch (e) {
      // Ollama unloads it on its own later
    }
  }
  loadedModel = model;
}

// What the AI is doing right now, for the panel and the corner pill:
// { state: "idle" | "waiting" | "starting" | "working", task, model,
//   title, videos, since, until }. "starting" means the model is being
// loaded into memory (the bigger one takes ~20 s the first time).
let activity = { state: "idle", since: Date.now() };
function setActivity(next) {
  activity = { ...next, since: Date.now() };
}
const TASK_NAMES = { "scout-vote": "second vote", "art-look": "fun once more", "essay-look": "maybe an essay", "re-sort": "sort again", "catch-up": "catch up", scored: "score", "full-check": "full check", review: "second look", "junk-check": "junk check", goals: "goals", "music-kinds": "kinds of music", "search-words": "search words", "second-opinion": "score", neutral: "shared score", "junk-twice": "score" };

async function askOllama(videos, model, opts = {}) {
  try {
    const answer = await askOllamaOnce(videos, model, opts);
    aiBack();
    return answer;
  } catch (e) {
    if (UNREACHABLE.test(String(e.message || e))) aiOff();
    throw e;
  } finally {
    setActivity({ state: "idle" });
  }
}

// Models answer in short plain lines (fast); one that can't keep to them
// is asked again in JSON for what it missed, and after two misses it gets
// JSON from then on (until the browser restarts).
const lineMisses = new Map();
const LINE_MISSES_ALLOWED = 2;

// Scout's first look at new videos. Junk needs two yeses: with your latest
// marks in the prompt as examples Scout called some good videos junk that it
// kept without them (2026-12-23), so what it calls junk is asked once more
// without the marks, all of a batch in one request. Any other answer
// replaces the first; no answer, or a failed request, leaves it. early gets
// the answers that are already sure, so only the doubtful ones wait.
async function firstLook(videos, model, opts, early) {
  const first = await askOllama(videos, model, opts);
  const junk = videos.filter((v) => first[v.id] && first[v.id].kind === "junk");
  // No marks yet: it would be the same question.
  if (!junk.length || !(await recentCorrections()).length) return first;
  const rest = Object.fromEntries(Object.entries(first).filter(([, a]) => a.kind !== "junk"));
  if (Object.keys(rest).length) await early(rest);
  let second = {};
  try {
    second = await askOllama(junk, model, { kind: "junk-twice", neutral: true });
  } catch (e) {
    log({ type: "error", kind: "junk-twice", error: String(e.message || e) });
  }
  const changed = junk.filter((v) => second[v.id] && second[v.id].kind !== "junk");
  log({ type: "junk-twice-result", model, asked: junk.length, answered: Object.keys(second).length, changed: changed.length, freed: changed.map((v) => ({ title: v.title, now: second[v.id].kind, score: second[v.id].score })) });
  // twice: its closer looks leave the marks out too (deepCheck), or they'd
  // make it junk again.
  return { ...first, ...Object.fromEntries(changed.map((v) => [v.id, { ...second[v.id], twice: true }])) };
}
// firstLook, with its answers saved and sent to the page (tabId null: to
// every YouTube tab). Returns what is now saved.
async function scoreNew(batch, model, opts, tabId) {
  const saved = {};
  const save = async (answers) => {
    const left = Object.fromEntries(Object.entries(answers).filter(([id]) => !saved[id]));
    Object.assign(saved, await writeModelResults(stamp(left, model, batch)));
  };
  const all = await firstLook(batch, model, opts, async (sure) => {
    await save(sure);
    notifyTab(tabId, { ...saved });
  });
  await save(all);
  // The sure ones were on the page during the second question: a mark you
  // made meanwhile is what's saved now.
  return Object.fromEntries(Object.keys(saved).map((id) => [id, memory.get(id) || saved[id]]));
}

async function askOllamaOnce(videos, model, opts = {}) {
  // Kinds of music: a missed line isn't worth a second request, and says
  // nothing about how the model answers the scoring prompt.
  if (opts.words) return askOllamaRaw(videos, model, { ...opts, partialOk: true });
  if (opts.music) return askOllamaRaw(videos, model, { ...opts, json: (lineMisses.get(model) || 0) >= LINE_MISSES_ALLOWED, partialOk: true });
  const json = !!opts.json || (lineMisses.get(model) || 0) >= LINE_MISSES_ALLOWED;
  const verdicts = await askOllamaRaw(videos, model, { ...opts, json, partialOk: !json });
  const missed = videos.filter((v) => !verdicts[v.id]);
  if (json || !missed.length) return verdicts;
  // A line or two missing is normal for a long batch; most of them
  // missing means the model didn't follow the format.
  if (missed.length > videos.length / 4) lineMisses.set(model, (lineMisses.get(model) || 0) + 1);
  log({ type: "format-fallback", model, videos: videos.length, missed: missed.length });
  try {
    return { ...verdicts, ...(await askOllamaRaw(missed, model, { ...opts, json: true })) };
  } catch (e) {
    if (Object.keys(verdicts).length) return verdicts;
    throw e;
  }
}

async function askOllamaRaw(videos, model, opts = {}) {
  const { queuedAt = Date.now(), kind = "scored" } = opts;
  const cold = loadedModel !== model;
  await useModel(model);
  setActivity({
    state: cold ? "starting" : "working",
    task: TASK_NAMES[kind] || kind,
    model,
    title: videos.length === 1 ? videos[0].title : null,
    videos: videos.length,
  });
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  const started = Date.now();
  try {
    const res = await fetch(`${F.OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        opts.words
          ? D.buildRequest(videos[0], model, opts.light)
          : opts.music
          ? MK.buildRequest(videos, model, { json: opts.json })
          : F.buildRequest(videos, model, opts.neutral ? [] : await recentCorrections(), { deep: opts.deep, images: opts.images, keepAlive: opts.keepAlive, json: opts.json })
      ),
      signal: eitherSignal(abort.signal, opts.signal),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 120);
      throw new Error(`Ollama answered ${res.status} ${detail}`);
    }
    const body = await res.json();
    const verdicts = opts.words ? D.parseResponse(videos, body, opts.light) : (opts.music ? MK : F).parseResponse(videos, body);
    const raw = String((body.message && body.message.content) || "");
    log({
      type: Object.keys(verdicts).length ? kind : "unreadable",
      model,
      format: opts.json ? "json" : "lines",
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
        why: opts.deep
          ? `full check: ${[
              v.category,
              v.transcript ? `transcript (${v.transcriptStatus})` : `no transcript: ${v.transcriptStatus || "?"}`,
              opts.images && opts.images.length && "thumbnail",
            ]
              .filter(Boolean)
              .join(", ")}`
          : undefined,
        score: verdicts[v.id] ? (verdicts[v.id].music ? "🎵" : verdicts[v.id].score) : null,
        kind: verdicts[v.id] ? verdicts[v.id].kind || verdicts[v.id].musicKind : undefined,
        fast: opts.fast,
      })),
    });
    if (!Object.keys(verdicts).length && !opts.partialOk) {
      throw new Error(`the model's answer couldn't be read: "${raw.slice(0, 60)}"`);
    }
    return verdicts;
  } catch (e) {
    const cancelled = opts.signal && opts.signal.aborted;
    if (!cancelled && !/couldn't be read/.test(String(e.message))) {
      log({ type: "error", model, videos: videos.length, totalMs: Date.now() - started, error: String(e.message || e) });
    }
    if (e.name === "AbortError" && opts.signal && opts.signal.aborted) throw new Error("cancelled");
    if (e.name === "AbortError") {
      throw new Error(`no answer from ${model} after ${TIMEOUT_MS / 1000} s`);
    }
    if (e instanceof TypeError || (e && e.name === "TypeError")) {
      throw new Error("can't reach Ollama on this computer (is it running?)");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// One request to Ollama at a time (a laptop runs one model call fastest
// when it isn't competing), newest first: the videos you are looking at
// now matter more than the ones you scrolled past. Full checks only run
// when nothing else is waiting, and a running one is cancelled (and put
// back) the moment on-screen videos need the model.
const waiting = [];
let running = false;
let runningDeep = null; // { abort, item } while a full check runs
function enqueue(task) {
  lastFastWork = Date.now();
  return new Promise((resolve, reject) => {
    waiting.push({ task, resolve, reject });
    if (runningDeep) runningDeep.abort.abort();
    pump();
  });
}
// The AI works on the same graphics chip as the page's animations, so it
// makes way while the Sprout switch glides and the new page is drawn (Tom,
// 2026-12-25: the switch often stutters).
const SWITCH_REST_MS = 1500;
let switchRest = 0; // until when
let switchTimer = null;
function makeWay() {
  switchRest = Date.now() + SWITCH_REST_MS;
  if (runningDeep) runningDeep.abort.abort(); // starts over afterwards
}
if (browser.storage.onChanged) {
  browser.storage.onChanged.addListener((changes, area) => area === "sync" && changes.myHome && makeWay());
}
async function pump() {
  if (running) return;
  const rest = switchRest - Date.now();
  if (rest > 0 && rest <= SWITCH_REST_MS) {
    clearTimeout(switchTimer);
    switchTimer = setTimeout(pump, rest);
    return;
  }
  const next = waiting.pop();
  if (!next) {
    runNextDeep();
    return;
  }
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

// ---------- Full check ----------
// The video's own page has what the card doesn't: the full description,
// the uploader's tags and YouTube's category. A full check is one more,
// slower look at the video with its thumbnail (read by the model's vision),
// one video at a time in the background. The page is opened only when it
// could change the result, and signed out: YouTube shouldn't take Sprout's
// lookups for yours (Tom asked, 2026-12-24).
const FETCH_TIMEOUT_MS = 8000;
async function fetchWithTimeout(url, { signal, anyStatus = false, ...init } = {}) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: eitherSignal(abort.signal, signal) });
    return res.ok || anyStatus ? res : null;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Video pages opened in the background are limited per day, so Sprout
// stays a light visitor (each is one ordinary page load). The best
// candidates come first anyway: Sage takes the highest scores first and
// full checks the videos about to be hidden. Past the limit, checks still
// run on the card and the thumbnail.
const PAGE_FETCHES_PER_DAY = 150;
let pageBudget = null; // { day, n, empty, restUntil }
// Never longer than a rest is: the clock was ahead when it began.
const pagesRest = () => pageBudget.restUntil > Date.now() && pageBudget.restUntil <= Date.now() + PAGE_REST_MS;
async function pagesLeft() {
  const day = new Date().toISOString().slice(0, 10);
  if (!pageBudget) pageBudget = (await store.get({ pageFetches: null })).pageFetches;
  if (pageBudget && pagesRest()) return 0;
  return !pageBudget || pageBudget.day !== day ? PAGE_FETCHES_PER_DAY : Math.max(0, PAGE_FETCHES_PER_DAY - pageBudget.n);
}
async function takePageFetch() {
  const day = new Date().toISOString().slice(0, 10);
  if (!pageBudget) pageBudget = (await store.get({ pageFetches: null })).pageFetches;
  if (!pageBudget || pageBudget.day !== day) pageBudget = { day, n: 0 };
  if (pageBudget.n >= PAGE_FETCHES_PER_DAY || pagesRest()) return false;
  pageBudget.n++;
  if (pageBudget.n === PAGE_FETCHES_PER_DAY) log({ type: "page-limit", limit: PAGE_FETCHES_PER_DAY });
  store.set({ pageFetches: pageBudget });
  return true;
}

// Signed out, YouTube may one day answer with something else than the page (a
// question, a check, another address). Sprout never goes around that: after
// five in a row it leaves YouTube alone for two hours, and checks on the card
// and thumbnail.
const EMPTY_PAGES = 5;
const PAGE_REST_MS = 2 * 3600000;
async function fetchVideoPage(id, signal) {
  if (!(await takePageFetch())) return null;
  const res = await fetchWithTimeout(`https://www.youtube.com/watch?v=${encodeURIComponent(id)}`, {
    credentials: "omit",
    redirect: "manual", // a consent page is yours to answer, so it's never opened
    anyStatus: true,
    signal,
  });
  if (!res) return null; // offline, slow or cancelled: that says nothing about YouTube
  const details = res.ok ? F.parseWatchPage(await res.text()) : null;
  const useful = !!details && !!(details.description || details.category || details.tags.length);
  pageBudget.empty = useful ? 0 : (pageBudget.empty || 0) + 1;
  if (pageBudget.empty >= EMPTY_PAGES) {
    pageBudget.empty = 0;
    pageBudget.restUntil = Date.now() + PAGE_REST_MS;
    log({ type: "page-rest", empty: EMPTY_PAGES });
  }
  store.set({ pageFetches: pageBudget });
  return useful ? details : null;
}

// Transcripts aren't fetched any more: the caption link on a video's page
// needs a token only YouTube's own player can make, so it came back empty
// for every check in Tom's logs, and each try was one more request.
// The old setting for the removed Android route.
if (browser.storage.sync.remove) browser.storage.sync.remove("androidTranscripts").catch(() => {});

let visionWorks = true; // set false if the model refuses images
async function fetchThumbnail(id, signal) {
  if (!visionWorks) return null;
  const res = await fetchWithTimeout(`https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg`, { signal });
  if (!res) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

// Which saved scores get a full check: the uncertain middle (1-7), where a
// wrong call hides something good or shows junk. Clear 0s and 8+, music,
// your own votes and final rules are left alone.
// Full checks: uncertain videos (1-7) to settle the score, and good ones
// (8+) to learn their themes for the home page's goals.
function wantsDeep(v) {
  if (F.userLiked(v) && !v.themes && v.user !== "kind") return true; // liked: learn its themes
  return !!v && !v.deep && !v.refined && !v.music && !v.user && !v.rule && !v.quick && v.score >= 1;
}
const uncertain = (v) => !v.user && v.score <= 7;
// Music gets no closer look, except a title that says it's a lesson: between
// songs in a batch, Scout calls some of those music.
const maybeLesson = (v, video) => !!v && !!v.music && !v.deep && !v.refined && !v.user && !v.rule && !v.quick && lessonTitle(video);

const DEEP_LIMIT = 80;
const deepQueue = new Map(); // id -> { video, tabId, verdict, at }
function queueDeep(videos, verdicts, tabId) {
  if (tabId == null) return;
  // Earlier in the list = higher on the page = sooner.
  const now = Date.now();
  videos.forEach((v, i) => {
    if (!(wantsDeep(verdicts[v.id]) || maybeLesson(verdicts[v.id], v)) || deepQueue.has(v.id)) return;
    deepQueue.set(v.id, { video: v, tabId, verdict: verdicts[v.id], at: now - i });
  });
  // Keep the newest; forget what was scrolled past long ago.
  while (deepQueue.size > DEEP_LIMIT) deepQueue.delete(deepQueue.keys().next().value);
  pump();
}

// Next full check: videos that are about to be hidden first (a wrong hide
// is the worse mistake), then other uncertain ones, then good ones (for
// their themes), newest first within each.
async function pickDeep() {
  const strictness = await getStrictness();
  let best = null;
  for (const item of deepQueue.values()) {
    const hides = F.shouldHide(item.verdict, strictness);
    const rank = (hides ? 2e15 : uncertain(item.verdict) ? 1e15 : 0) + item.at;
    if (!best || rank > best.rank) best = { item, rank };
  }
  return best && best.item;
}

let deepStarting = false;
async function runNextDeep() {
  if (running || deepStarting) return;
  if (!deepQueue.size) return runNextReview();
  deepStarting = true;
  const item = await pickDeep();
  deepStarting = false;
  if (!item || running || waiting.length) return pump();
  deepQueue.delete(item.video.id);
  running = true;
  const abort = new AbortController();
  runningDeep = { abort, item };
  try {
    await deepCheck(item, abort.signal);
  } catch (e) {
    if (abort.signal.aborted) {
      deepQueue.set(item.video.id, item); // try again later
      // Stop the "checking" pulse: a full queue may forget this one, and then
      // nothing else would.
      notifyTab(item.tabId, { [item.video.id]: memory.get(item.video.id) || item.verdict });
    } else log({ type: "error", kind: "full check", title: item.video.title, error: String(e.message || e) });
  } finally {
    runningDeep = null;
    running = false;
    pump();
  }
}

// Would the video's own page be worth opening for this look? See deepCheck.
async function pageCouldChange(a, verdict, review, title) {
  if (!(await pagesLeft())) return false;
  const shown = F.judged({ ...a, pv: F.PROMPT_VERSION }, title);
  const before = F.capScore(verdict) || {};
  const strictness = await getStrictness();
  if (F.shouldHide(shown, strictness) !== F.shouldHide(before, strictness)) return true;
  if (!!shown.music !== !!(before.music || before.kind === "music")) return true;
  if (review) {
    if (F.GROWTH.includes(shown.kind) !== F.GROWTH.includes(before.kind)) return true;
    if (F.GROWTH.includes(shown.kind) && (shown.quality === "high" || shown.quality === "top")) return true;
  }
  return false;
}

async function deepCheck({ video, tabId, verdict, review }, signal) {
  verdict = F.unjunk(verdict);
  const model = review ? review.model : await getModel();
  // The model was switched since this was queued: the new one scores the
  // card first, and that queues a new full check.
  if (!review && F.forModel(verdict, model).quick) return;
  if (signal.aborted) throw new Error("cancelled");
  notifyTab(tabId, { [video.id]: { ...verdict, checking: true } });
  // First a look at the card and the thumbnail (an image from YouTube's
  // image server, not a page). The video's own page is opened only when
  // that look could change the result: it disagrees with the card score
  // about hiding, or (for Sage) about growth, or it's a 9/10 candidate.
  // When the two looks agree, the page rarely changes anything, and each
  // page opened is a request to YouTube (Tom's legal check: keep them few).
  // Transcripts aren't fetched: without YouTube's own player token they
  // came back empty for every check in Tom's logs.
  const image = video.linkOnly ? null : await fetchThumbnail(video.id, signal);
  if (signal.aborted) throw new Error("cancelled");
  const askKind = review
    ? { kind: "review", deep: true, keepAlive: "10m", fast: verdict.kind || verdict.score }
    : { kind: "full-check", deep: true };
  if (verdict.twice) askKind.neutral = true;
  const look = async (full, withImage) => {
    try {
      return (await askOllama([full], model, { ...askKind, images: withImage ? [withImage] : [], signal }))[video.id];
    } catch (e) {
      if (!withImage || signal.aborted || !/image|vision|multimodal/i.test(String(e.message))) throw e;
      visionWorks = false; // this model can't see: carry on with text only
      return (await askOllama([full], model, { ...askKind, signal }))[video.id];
    }
  };
  let a = await look({ ...video, transcriptStatus: "not fetched" }, image);
  if (!a) throw new Error("no score in the full check");
  // Music, says this look, of what's surely a lesson and what the look before
  // called learn, make or think: that call stays. (Sage does this to one
  // lesson in eight.) The title has to be a clear one: a song that Scout took
  // for a lesson has only this look to put it right.
  const kept = !!a.music && lessonTitle(video) && F.surelyLesson(video.title) && F.GROWTH.includes(F.modernKind(verdict.kind, verdict.goals));
  if (kept) a = Object.fromEntries(["kind", "quality", "score", "goals", "themes"].filter((k) => k in verdict).map((k) => [k, verdict[k]]));
  let page = null;
  if (!video.linkOnly && (await pageCouldChange(a, verdict, review, video.title))) {
    page = await fetchVideoPage(video.id, signal);
    if (signal.aborted) throw new Error("cancelled");
    // YouTube files music lessons under Music too: there the AI's word counts.
    const lesson = F.GROWTH.includes(a.kind) && lessonTitle(video);
    if (page && page.category === "Music" && !lesson) a = { ...F.MUSIC };
    else if (page) {
      const full = { ...video, description: page.description || video.description, category: page.category, tags: page.tags, transcriptStatus: "not fetched" };
      const read = await look(full, image);
      if (read && !(lesson && read.music)) a = read;
    }
  }
  // The full check knows more than the card, so its kind replaces the one
  // from the quick look at the card.
  // The page's category is noted only where it had the last word. A title that
  // says lesson was judged by the AI, so it doesn't come back (lessonBack).
  let result = a.music
    ? { ...F.MUSIC, deep: true, ...(page && page.category === "Music" && !lessonTitle(video) ? { category: "Music" } : {}) }
    : { ...a, deep: true, fast: verdict.kind || verdict.score, full: kept ? "music" : a.kind || a.score, page: !!page, thumbnail: !!image };
  // Junk only counts once the video's page was read: otherwise the verdict
  // it had stays, with what this look learned (themes, goals).
  if (result.kind === "junk" && !page && verdict.kind && verdict.kind !== "junk") {
    const goals = verdict.goals || result.goals;
    result = F.keepFirst({ ...result, ...(goals ? { goals } : {}) }, { kind: F.modernKind(verdict.kind, goals), quality: verdict.quality });
  }
  result.model = model;
  result.pv = F.PROMPT_VERSION;
  if (verdict.twice) result.twice = true;
  if (review) {
    result.refined = model;
    // Scout's own call, kept when Sage looks at its own older verdict again.
    const scout = verdict.refined
      ? { kind: verdict.fast, score: verdict.fastScore, quality: verdict.fastQuality, model: verdict.fastModel, pv: verdict.fastPv }
      : verdict;
    result.fast = verdict.music ? "music" : scout.kind || scout.score;
    result.fastScore = verdict.music ? null : scout.score;
    result.fastQuality = scout.quality || null;
    result.fastModel = scout.model;
    result.fastPv = scout.pv || 1; // the rules Scout's vote was given under
    if (!result.themes && verdict.themes) result.themes = verdict.themes;
    if (!result.goals && verdict.goals) result.goals = verdict.goals;
  }
  if (verdict.wasFun) result.wasFun = verdict.wasFun; // see artLook
  result = F.judged(result, video.title); // 10 needs Sage and Scout to agree
  if (verdict.art > result.art) result.art = verdict.art; // Sage's one look at an essay stays the only one
  if (result.wasFun && !result.music && !F.GROWTH.includes(result.kind)) {
    // It was plain fun, and only this second chance brought it here: that
    // must never end in hiding it, and a low "fun" hides it as well as junk
    // does. What it was again, with its old score, and settled.
    const { wasFun, kind, quality, score, goals, themes, ...looked } = result;
    result = { ...wasFun, ...looked };
  }
  // A vote you gave while the check ran wins.
  const current = (await readCache([video.id]))[video.id];
  if (current && current.refined && !review) {
    notifyTab(tabId, { [video.id]: current }); // the bigger model already settled it
    return;
  }
  if (current && current.user) {
    const kept = { ...current };
    if (result.themes) kept.themes = result.themes;
    if (result.goals) kept.goals = result.goals;
    if (result.themes || result.goals) await writeCache({ [video.id]: kept });
    if (page) rememberPage(video.id, page);
    notifyTab(tabId, { [video.id]: kept });
    return;
  }
  await writeCache({ [video.id]: result });
  if (page) rememberPage(video.id, page);
  if (!result.music) learn([video], { [video.id]: result });
  notifyTab(tabId, { [video.id]: result });
}

// tabId null: every open YouTube tab (the review pass isn't tied to one).
function notifyTab(tabId, verdicts) {
  if (!browser.tabs) return;
  if (tabId != null) {
    browser.tabs.sendMessage(tabId, { type: "verdicts", verdicts }).catch(() => {});
    return;
  }
  if (!browser.tabs.query) return;
  browser.tabs
    .query({ url: "https://www.youtube.com/*" })
    .then((tabs) => tabs.forEach((t) => notifyTab(t.id, verdicts)))
    .catch(() => {});
}

// Benchmark only: the benchmark's videos have no real page, so its version
// of the full check is a solo re-look at the text for the uncertain middle,
// weighted the same way.
async function scoreBatch(batch, model, queuedAt = Date.now(), recheck = false) {
  const first = await enqueue(() => askOllama(batch, model, { queuedAt }));
  if (!recheck) return first;
  for (const v of batch) {
    const a = first[v.id];
    if (!wantsDeep(a)) continue;
    try {
      const solo = await enqueue(() => askOllama([v], model, { kind: "full-check", deep: true }));
      const b = solo[v.id];
      if (b) first[v.id] = b;
    } catch (e) {
      break;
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
const quickLoaded = store.get({ quick: null }).then(async ({ quick }) => {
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
    store.set({ quick: quickModel });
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

// What the shared list says, for videos without a score of your own
// (share.js; nothing unless you joined).
const sharedGuesses = async (ids) => {
  try {
    return globalThis.BYT_SHARED ? await globalThis.BYT_SHARED(ids) : {};
  } catch (e) {
    console.warn("shared scores", e);
    return {};
  }
};

// Instant answers for a page's videos: saved scores, the channel shortcut,
// the shared list, then the quick pass. Never waits for the AI model.
async function lookup(videos, tabId) {
  const unique = [...new Map(videos.map((v) => [v.id, v])).values()];
  const model = await getModel();
  const { known, old } = await readScores(unique.map((v) => v.id), model);
  noteSeenOld(unique);
  noteSeen(unique);
  await hideBlocked(unique, known, old);
  let rest = unique.filter((v) => !known[v.id]);
  const guessed = await channelGuesses(rest, model);
  if (Object.keys(guessed).length) {
    Object.assign(known, await writeModelResults(guessed));
    rest = rest.filter((v) => !guessed[v.id]);
  }
  await quickLoaded;
  const quick = {};
  const shared = await sharedGuesses(rest.map((v) => v.id));
  for (const v of rest) {
    // A score from the previous model beats a guess from the title's words.
    const q =
      old[v.id] ||
      channelRule(v) ||
      shared[v.id] ||
      Q.quickVerdict(quickModel, v);
    if (q) quick[v.id] = q;
  }
  const counts = { rule: 0, words: 0 };
  for (const [id, q] of Object.entries(quick)) {
    if (q.quick === F.OLD_MODEL || q.quick === "shared") continue;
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
      saved: unique.length - rest.length + Object.keys(old).length,
      rule: counts.rule,
      words: counts.words,
      results: rest
        .filter((v) => (quick[v.id] && !old[v.id]) || (known[v.id] && known[v.id].rule))
        .map((v) => {
          const q = quick[v.id] || known[v.id];
          return { title: v.title, channel: v.channel, duration: v.duration, score: q.music ? "🎵" : q.score, why: q.reason || q.rule };
        }),
    });
  }
  queueDeep(unique, known, tabId);
  return { verdicts: known, quick };
}

// The video page reads saved scores only. For a video without one:
// { verdict } is what its card would show right away (a final answer, or a
// guess with .quick set), and with score: true Scout scores it, like a card.
// No tab is passed on: that would queue a full check, which asks YouTube
// for a page Tom already has open.
async function watchVerdict(id, score) {
  if (!id) return { verdict: null };
  const k = L.libKey(id);
  const rec = (await store.get([k]))[k];
  if (!rec || !rec.title) return { verdict: null };
  const video = { id, title: rec.title, channel: rec.channel, duration: rec.durationText };
  const { verdicts, quick = {}, error } = await (score ? classify([video], null) : lookup([video], null));
  return { verdict: verdicts[id] || quick[id] || null, error };
}

async function classify(videos, tabId) {
  const unique = [...new Map(videos.map((v) => [v.id, v])).values()];
  const model = await getModel();
  const { known } = await readScores(unique.map((v) => v.id), model);
  await hideBlocked(unique, known, {});
  let todo = unique.filter((v) => !known[v.id]);
  const guessed = await channelGuesses(todo, model);
  if (Object.keys(guessed).length) {
    Object.assign(known, await writeModelResults(guessed));
    log({ type: "channel", videos: Object.keys(guessed).length });
    todo = todo.filter((v) => !guessed[v.id]);
  }
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    try {
      const queuedAt = Date.now();
      const fresh = await enqueue(() => scoreNew(batch, model, { queuedAt }, tabId));
      Object.assign(known, fresh);
      await recordChannelScores(batch, fresh, model);
      learn(batch, fresh);
      queueDeep(batch, fresh, tabId);
      forgetMissed(batch);
      lastError = null;
    } catch (e) {
      lastError = String(e.message || e);
      if (lastError !== "cancelled") rememberMissed(todo.slice(i));
      break;
    }
  }
  trimCache();
  return { verdicts: known, error: lastError };
}

// ---------- When the AI is off ----------
// With Ollama closed, Sprout falls back to the quick rules. It checks for
// Ollama every few seconds (the pages ask too, so this works even after
// the background went to sleep) and, once it's back, tells the YouTube
// tabs to carry on and scores the videos it missed meanwhile.
const UNREACHABLE = /can't reach Ollama/;
const AI_POLL_MS = globalThis.BYT_REVIEW_TIMING ? 0 : 15000;
let aiDownSince = 0;
let aiPollTimer = null;

function aiOff() {
  if (aiDownSince) return;
  aiDownSince = Date.now();
  loadedModel = null; // whatever was loaded is gone with Ollama
  log({ type: "ai-off" });
  pollAi();
}

function pollAi() {
  clearTimeout(aiPollTimer);
  if (!aiDownSince || !AI_POLL_MS) return;
  aiPollTimer = setTimeout(async () => {
    aiPollTimer = null;
    if (!(await aiUp())) pollAi();
  }, AI_POLL_MS);
}

// Is Ollama answering? A tiny request that doesn't load any model.
async function aiUp() {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 3000);
  try {
    await fetch(`${F.OLLAMA_URL}/api/version`, { signal: abort.signal });
  } catch (e) {
    if (!aiDownSince) aiOff();
    return false;
  } finally {
    clearTimeout(timer);
  }
  aiBack();
  return true;
}

function aiBack() {
  if (!aiDownSince) return;
  log({ type: "ai-back", offMs: Date.now() - aiDownSince });
  aiDownSince = 0;
  lastError = null;
  clearTimeout(aiPollTimer);
  reviewSkip.clear(); // reviews that failed while it was off
  goalsSkip.clear();
  nameSkip.clear();
  artSkip.clear();
  reviewInstalled = { model: null, ok: false, at: 0 };
  if (browser.tabs && browser.tabs.query) {
    browser.tabs
      .query({ url: "https://www.youtube.com/*" })
      .then((tabs) => tabs.forEach((t) => browser.tabs.sendMessage(t.id, { type: "ai-back" }).catch(() => {})))
      .catch(() => {});
  }
  scheduleReview(REVIEW_IDLE_MS); // then catch up on what was missed
}

// Videos a page wanted scored while the AI was off (kept in storage, so
// closing the tab or a browser restart doesn't lose them).
const MISSED_LIMIT = 400;
let missedQueue = Promise.resolve();
function changeMissed(change) {
  missedQueue = missedQueue
    .then(async () => {
      const { missed = [] } = await store.get({ missed: [] });
      const next = change(Array.isArray(missed) ? missed : []);
      if (next) await store.set({ missed: next.slice(-MISSED_LIMIT) });
    })
    .catch(() => {});
  return missedQueue;
}
function rememberMissed(videos) {
  const fresh = videos.filter((v) => v && v.id && v.title);
  if (!fresh.length) return missedQueue;
  return changeMissed((missed) => {
    const ids = new Set(fresh.map((v) => v.id));
    const keep = (v) => ({ id: v.id, title: v.title, channel: v.channel, duration: v.duration, meta: v.meta, description: v.description });
    return [...missed.filter((v) => !ids.has(v.id)), ...fresh.map(keep)];
  });
}
function forgetMissed(videos) {
  const ids = new Set(videos.map((v) => v.id));
  return changeMissed((missed) => (missed.some((v) => ids.has(v.id)) ? missed.filter((v) => !ids.has(v.id)) : null));
}

// Scout scores the missed videos, newest first, 12 at a time, when nothing
// on screen needs it (before Sage's second looks).
let catchingUp = false;
async function catchUpMissed() {
  if (running || catchingUp || waiting.length || aiDownSince) return false;
  catchingUp = true;
  try {
    await missedQueue;
    const { missed = [] } = await store.get({ missed: [] });
    if (!Array.isArray(missed) || !missed.length) return false;
    await memoryLoaded;
    const scored = (v) => {
      const known = memory.get(v.id);
      return known && !known.quick && !known.rule;
    };
    const done = missed.filter(scored);
    const batch = missed.filter((v) => !scored(v)).slice(-BATCH).reverse();
    if (!batch.length) {
      await forgetMissed(done);
      return false;
    }
    running = true;
    const model = await getModel();
    try {
      const fresh = await scoreNew(batch, model, { kind: "catch-up" }, null);
      await recordChannelScores(batch, fresh, model);
      learn(batch, fresh);
      notifyTab(null, fresh);
      log({ type: "caught-up", videos: Object.keys(fresh).length, left: missed.length - done.length - batch.length });
      await forgetMissed([...done, ...batch]);
    } catch (e) {
      log({ type: "error", kind: "catch-up", error: String(e.message || e) });
      if (!UNREACHABLE.test(String(e.message || e))) await forgetMissed([...done, ...batch]); // don't retry forever
      return false;
    }
    return true;
  } finally {
    catchingUp = false;
    if (running) {
      running = false;
      if (waiting.length) pump();
      else scheduleReview(REVIEW_REST_MS);
    }
  }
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
      const kinds = {};
      items.forEach((v, i) => {
        const q = Q.quickVerdict(null, v);
        if (q) {
          scores[i] = q.score;
          kinds[i] = q.music ? "music" : q.score <= 2 ? "junk" : undefined;
          byRule++;
        }
      });
      const forAI = items.map((v, i) => ({ ...v, index: i })).filter((v) => scores[v.index] === undefined);
      for (let i = 0; i < forAI.length; i += BATCH) {
        const batch = forAI.slice(i, i + BATCH);
        try {
          const verdicts = await scoreBatch(batch, model, Date.now(), true);
          batch.forEach((v) => {
            if (!verdicts[v.id]) return;
            scores[v.index] = verdicts[v.id].score;
            kinds[v.index] = verdicts[v.id].music ? "music" : verdicts[v.id].kind;
          });
        } catch (e) {
          failure = String(e.message || e);
          break;
        }
      }
      // Sage's real job is one video at a time: time 3 of those, and see
      // how much memory the model takes, so a model easy on the laptop
      // can be picked, not only an accurate one.
      const solo = [];
      if (!failure) {
        for (const v of forAI.slice(0, 3)) {
          const t0 = Date.now();
          try {
            await enqueue(() => askOllama([v], model, { kind: "full-check", deep: true }));
            solo.push(Date.now() - t0);
          } catch (e) {
            break;
          }
        }
      }
      let memoryMB = null;
      try {
        const ps = await (await fetch(`${F.OLLAMA_URL}/api/ps`)).json();
        const m = (ps.models || []).find((x) => x.name === model || x.name === `${model}:latest` || x.model === model);
        if (m) memoryMB = Math.round((m.size || 0) / 1048576);
      } catch (e) {
        memoryMB = null;
      }
      const summary = F.summarizeBenchmark(videos, scores, strictness, kinds);
      const entry = {
        soloMs: solo.length ? Math.round(solo.reduce((a, b) => a + b, 0) / solo.length) : null,
        soloFirstMs: solo.length ? solo[0] : null, // includes loading the model
        memoryMB,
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
      // Let the fanless laptop cool down so the next model isn't slowed by
      // the last one's heat.
      if (model !== models[models.length - 1] && !globalThis.BYT_REVIEW_TIMING) {
        log({ type: "benchmark-cooldown", seconds: 30 });
        await new Promise((r) => setTimeout(r, 30000));
      }
    }
    return { results };
  } finally {
    benchmarkRunning = false;
  }
}

// ---------- Review pass ----------
// A slower, better model (gemma4:e4b-it-qat by default; gemma4:12b was too heavy for a 16 GB Air) checks videos again with
// everything a full check sees, once the fast model has nothing to do:
// best scores first, so what the home page shows is checked first. Any
// on-screen work stops it at once (it's picked up again later), and it
// rests between videos so the fanless laptop doesn't heat up.
const REVIEW_TIMING = globalThis.BYT_REVIEW_TIMING || {}; // tests only
const REVIEW_IDLE_MS = REVIEW_TIMING.idle ?? 8000; // after the last on-screen request
const REVIEW_REST_MS = REVIEW_TIMING.rest ?? 3000; // between reviews
let lastFastWork = 0;
let reviewTimer = null;
let reviewInstalled = { model: null, ok: false, at: 0 };
let reviewsDone = 0;
const reviewSkip = new Set(); // no title known: can't be reviewed

// Once: Sage on gemma4:12b froze a 16 GB Air, so it moves to the lighter
// default (Tom's benchmark: 91% vs 92%, ~2 s vs ~25 s per closer look).
browser.storage.sync.get({ reviewModel: null, reviewModelMoved: false }).then(({ reviewModel, reviewModelMoved }) => {
  if (reviewModelMoved) return;
  const update = { reviewModelMoved: true };
  if (reviewModel === "gemma4:12b") update.reviewModel = F.DEFAULT_REVIEW_MODEL;
  browser.storage.sync.set(update);
});

async function getReview() {
  const { reviewOn, reviewModel } = await browser.storage.sync.get({
    reviewOn: true,
    reviewModel: F.DEFAULT_REVIEW_MODEL,
  });
  return { on: !!reviewOn, model: reviewModel || F.DEFAULT_REVIEW_MODEL };
}

// "Installed" is remembered for 10 minutes; "not installed" only for 15
// seconds, so a model pulled while the extension runs is found at once.
// A tag name matches with or without ":latest", and "gemma4:12b" also
// matches a pulled variant such as "gemma4:12b-it-qat".
const sameModelName = (want, have) =>
  have === want || have === `${want}:latest` || (want.includes(":") && have.startsWith(`${want}-`));
// Sage under another name: Ollama's own app downloads the same AI as
// "gemma4" or "gemma4:e4b" (Tom's second laptop, 2026-12-24). Any of them
// will do if it fits next to a browser in 16 GB; the smallest first. Never
// a ":cloud" one: those don't run on this computer.
const SAGE_NAMES = /^gemma4(:latest|:e4b(-[\w.-]+)?)?$/;
const SAGE_MAX_BYTES = 8e9;
function findReviewModel(models, want, scout) {
  const named = models.filter((m) => !m.remote_host && !/cloud$/i.test(m.name || m.model || "")).map((m) => ({ name: String(m.name || m.model || ""), size: m.size || 0 }));
  const low = (n) => n.toLowerCase();
  const exact = named.find((m) => sameModelName(want, m.name)) || named.find((m) => sameModelName(low(want), low(m.name)));
  if (exact || want !== F.DEFAULT_REVIEW_MODEL) return { found: exact };
  const others = named.filter((m) => SAGE_NAMES.test(low(m.name)) && m.name !== scout).sort((a, b) => a.size - b.size);
  return { found: others.find((m) => m.size <= SAGE_MAX_BYTES), tooBig: others[0] };
}
async function reviewModelInstalled(model, fresh = false) {
  const age = Date.now() - reviewInstalled.at;
  if (!fresh && reviewInstalled.model === model && age < (reviewInstalled.ok ? 10 * 60000 : 15000)) return reviewInstalled.ok;
  let ok = false;
  let problem = null;
  let tooBig = null;
  let name = reviewInstalled.name;
  try {
    const res = await fetch(`${F.OLLAMA_URL}/api/tags`);
    if (!res.ok) problem = res.status === 403 ? "origin" : "ollama";
    const { models } = res.ok ? await res.json() : {};
    const look = findReviewModel(models || [], model, await getModel());
    ok = !!look.found;
    name = ok ? look.found.name : null;
    if (!ok && look.tooBig) tooBig = look.tooBig.name;
  } catch (e) {
    problem = "offline";
  }
  reviewInstalled = { model, ok, problem, name, tooBig, at: Date.now() };
  return ok;
}

// Sage skips what's already below 5 (Tom: not worth its time) and music.
const SAGE_MIN_SCORE = 5;
// Sage's own older verdicts are looked at again only when the rules
// changed for them: before prompt version 3 (the categories of 0.28.0),
// the ones that are now learn, make or think.
const staleRefined = (v) =>
  !!v.refined && (v.pv || 1) < F.PROMPT_VERSION && F.GROWTH.includes(F.modernKind(v.kind, v.goals));
// One that Sage freed from its card (junkCheck) still gets the full look.
const wantsReview = (saved, v = F.unjunk(saved)) =>
  !!v && (!v.refined || staleRefined(v) || (!!v.second && v.kind !== "junk")) && !v.user && !v.music && v.kind !== "music" && !v.rule && !v.quick && !v.checking &&
  Number.isFinite(v.score) && v.score >= SAGE_MIN_SCORE;

// Never seen in a list, only opened from a link: Sage looks at its title and
// channel and asks YouTube for nothing.
const linkOnly = (rec) => Object.keys(rec.where || {}).join() === "direct";

// The best-scored unreviewed videos we know a title for.
async function nextReview() {
  await memoryLoaded;
  // What Scout's look at old fun moves up waits until that's done, or the two
  // models would take turns for every few videos.
  const lookingAtFun = artLeft(false).length > 0;
  const candidates = [...memory.entries()]
    .filter(([id, v]) => wantsReview(v) && !reviewSkip.has(id) && !(lookingAtFun && v.wasFun && !v.refined))
    .map(([id, v]) => [id, F.unjunk(v)])
    .sort(([, a], [, b]) => b.score - a.score || (b.t || 0) - (a.t || 0))
    .slice(0, 40);
  if (!candidates.length) return null;
  const libs = await store.get(candidates.map(([id]) => L.libKey(id)));
  for (const [id, verdict] of candidates) {
    const rec = libs[L.libKey(id)];
    if (rec && rec.title) {
      return { video: { id, title: rec.title, channel: rec.channel, duration: rec.durationText, meta: [rec.viewsText, rec.ageText].filter(Boolean).join(", "), linkOnly: linkOnly(rec) }, verdict, tabId: null };
    }
    reviewSkip.add(id);
  }
  return nextReview();
}

// ---------- Sage on what Scout calls junk ----------
// Scout hides some good videos at first sight, mostly ones with loud titles
// in other languages than English. Sage looks once at the card's text and
// has the last word: on 23 good and 42 junk videos Scout had hidden, it
// freed 19 and 11 (2026-12-23). Only videos you're being shown now, before
// Sage's other work. The thumbnail made Sage see junk more often, not less.
const seenNow = new Map(); // id -> video, latest last
function noteSeen(videos) {
  for (const v of videos) {
    if (!v.title) continue;
    seenNow.delete(v.id);
    seenNow.set(v.id, v);
  }
  while (seenNow.size > 200) seenNow.delete(seenNow.keys().next().value);
}
const wantsJunkCheck = (saved, strictness, v = F.unjunk(saved)) =>
  !!v && v.kind === "junk" && !v.refined && !v.second && !(v.deep && v.page) && (v.pv || 1) >= F.PROMPT_VERSION &&
  !v.user && !v.rule && !v.quick && !v.fromChannel && !v.byChannel && F.shouldHide(v, strictness);
async function nextJunkCheck() {
  await memoryLoaded;
  const strictness = await getStrictness();
  for (const video of [...seenNow.values()].reverse()) {
    const verdict = memory.get(video.id);
    if (wantsJunkCheck(verdict, strictness) && !reviewSkip.has(video.id)) return { video, verdict, tabId: null, card: true };
  }
  return null;
}
async function junkCheck({ video, verdict, review }, signal) {
  notifyTab(null, { [video.id]: { ...verdict, checking: true } });
  const a = (await askOllama([video], review.model, { kind: "junk-check", keepAlive: "10m", fast: "junk", signal }))[video.id];
  if (!a) throw new Error("no answer about this junk");
  if (signal.aborted) throw new Error("cancelled");
  const current = memory.get(video.id);
  if (!current || current.user || current.refined) return notifyTab(null, { [video.id]: current || verdict }); // marked meanwhile
  const goals = a.goals || verdict.goals;
  const result = F.judged({
    ...(a.kind === "junk" ? verdict : { ...a, ...(verdict.themes ? { themes: verdict.themes } : {}) }),
    ...(goals ? { goals } : {}),
    second: true,
    model: review.model,
    refined: review.model,
    pv: F.PROMPT_VERSION,
    fast: "junk", // so it can't become a 9: that takes both AIs
    fastScore: verdict.score,
    fastQuality: verdict.quality || null,
    fastModel: verdict.model,
    fastPv: verdict.pv || 1,
  }, video.title);
  await writeCache({ [video.id]: result });
  if (!result.music) learn([video], { [video.id]: result });
  notifyTab(null, { [video.id]: result });
}

function scheduleReview(ms) {
  clearTimeout(reviewTimer);
  reviewTimer = setTimeout(() => {
    reviewTimer = null;
    pump();
  }, ms);
}

// Ollama's words when a model doesn't fit next to everything else.
const NO_ROOM = /more system memory|out of memory|insufficient memory/i;
const SAGE_REST_MS = 30 * 60000;
let sageRestsUntil = 0; // trying again every minute would only choke the computer
let reviewStarting = false;
async function scoutsIdleJobs() {
  return (
    (await catchUpMissed()) ||
    (await recheckOld()) || // old scores, sorted into the new categories
    (await scoutVote(false)) || // a full batch of Scout's second votes
    (await backfillGoals()) ||
    (await nameMusic(false)) // a full batch of music to name
  );
}
async function runNextReview() {
  if (running || reviewStarting || waiting.length || deepQueue.size) return;
  const idle = Date.now() - lastFastWork;
  if (idle < REVIEW_IDLE_MS) {
    setActivity({ state: "waiting", task: "second look", until: Date.now() + REVIEW_IDLE_MS - idle });
    return scheduleReview(REVIEW_IDLE_MS - idle);
  }
  // Sage's look at junk goes first: a good video that's hidden now is worth
  // more than any old score. All that wait are done in a row (each one
  // comes back here), so the models are swapped once, not for every video.
  let item = null;
  let review = null;
  const sage = async (next) => {
    reviewStarting = true;
    try {
      review = await getReview();
      if (review.on && Date.now() >= sageRestsUntil && review.model !== (await getModel()) && (await reviewModelInstalled(review.model))) {
        review = { ...review, model: reviewInstalled.name || review.model };
        item = await next();
      }
    } finally {
      reviewStarting = false;
    }
  };
  // Except while you look at "Go deeper": one short answer you wait for.
  if (wordsNow) await sage(nextWords);
  if (!item) await sage(nextJunkCheck);
  // Search words for the video you have open: later they'd be too late.
  if (!item && wordsWanted.size) await sage(nextWords);
  if (!item && (await scoutsIdleJobs())) return; // ran one; pump comes back here
  // Sage no longer needs a video page for each look (see deepCheck), so it
  // keeps working after the day's pages are used up.
  if (!item) await sage(nextReview);
  if (!item) {
    if (await scoutVote(true)) return; // Sage is done: the rest of Scout's votes
    if (await nameMusic(true)) return; // and the rest of the music
    if (await artLook()) return; // what was fun under the old rules: Scout's own
    // Then Sage's, and last what Scout calls fun that may be an essay.
    await sage(async () => (await nextArtLook()) || nextEssayLook());
  }
  if (!item) {
    // Spare time only: share.js scores a batch for the shared list, then
    // pump comes back here. Otherwise lookups and classify wake it again.
    if (globalThis.BYT_SHARE_IDLE) await globalThis.BYT_SHARE_IDLE();
    return;
  }
  if (running || waiting.length || deepQueue.size) return pump();
  running = true;
  const abort = new AbortController();
  runningDeep = { abort, item };
  let rest = REVIEW_REST_MS;
  try {
    await (item.words ? writeWords : item.card ? junkCheck : item.art ? sagesArtLook : item.essay ? essayLook : deepCheck)({ ...item, review }, abort.signal);
    reviewsDone++;
  } catch (e) {
    if (abort.signal.aborted) {
      notifyTab(null, { [item.video.id]: item.verdict }); // stop the "checking" pulse
    } else {
      if (NO_ROOM.test(String(e.message || e))) {
        sageRestsUntil = Date.now() + SAGE_REST_MS;
        notifyTab(null, { [item.video.id]: item.verdict });
      } else (item.words ? wordsSkip : item.art ? artSkip : item.essay ? essaySkip : reviewSkip).add(item.video.id);
      log({ type: "error", kind: "review", title: item.video.title, error: String(e.message || e) });
      rest = 60000; // e.g. Ollama gone or out of memory: try again in a minute
    }
  } finally {
    runningDeep = null;
    running = false;
    if (waiting.length || deepQueue.size) pump();
    else scheduleReview(rest);
  }
}

// ---------- The categories of 0.28.0: sorting old scores again ----------
// Scores from before prompt version 3 show at once, renamed (capScore),
// and Scout sorts them again when it has nothing else to do, best first:
// everything it called learn, deep, news or gaming, and old fun and junk
// only when they're seen again on a page. Never music, your marks, rule
// answers or Sage's (Sage re-checks its own, see staleRefined). Old music
// has its own rule, see oldMusic.
const RECHECK_KINDS = new Set(["learn", "deep", "news", "gaming"]);
const oldScout = (v) =>
  !!v && (v.pv || 1) < F.PROMPT_VERSION && !v.user && !v.refined && !v.music && v.kind !== "music" && !v.rule && !v.quick &&
  !v.fromChannel && !v.byChannel && !!v.kind;
// Music called before prompt 3 is looked at again last, and only where
// nothing else says it's music: not the title, not the channel's other
// videos. (One wrong call used to make a video "music" for good.)
const oldMusic = (v) =>
  !!v && !!v.music && (v.pv || 1) < F.PROMPT_VERSION && !v.user && !v.refined && !v.rule && !v.quick && !v.fromChannel && !v.byChannel;
// The card alone can take a video out of music, but not hide it.
function recheckedMusic(before, now) {
  if (!now || now.music) return now;
  const weak = now.kind === "junk" || now.quality === "low" || F.shouldHide(now);
  return weak ? { ...before, pv: F.PROMPT_VERSION } : now;
}
const seenOld = new Map(); // id -> video, old fun/junk seen on a page lately
function noteSeenOld(videos) {
  for (const v of videos) {
    const saved = memory.get(v.id);
    if (oldScout(saved) && !RECHECK_KINDS.has(saved.kind) && v.title) seenOld.set(v.id, v);
  }
  while (seenOld.size > 200) seenOld.delete(seenOld.keys().next().value);
}
const recheckSkip = new Set();
let rechecking = false;
async function recheckOld() {
  if (running || rechecking || waiting.length || aiDownSince) return false;
  rechecking = true;
  try {
    await memoryLoaded;
    let batch = [...seenOld.values()].filter((v) => oldScout(memory.get(v.id))).slice(-BATCH);
    // Videos with no saved title are skipped (and remembered as such), so
    // a few rounds find a batch if there is one.
    for (let round = 0; !batch.length && round < 5; round++) {
      const left = [...memory.entries()].filter(([id]) => !recheckSkip.has(id));
      let old = left.filter(([, v]) => oldScout(v) && RECHECK_KINDS.has(v.kind));
      if (!old.length) old = left.filter(([, v]) => oldMusic(v));
      const ids = old
        .sort(([, a], [, b]) => (b.score || 0) - (a.score || 0) || (b.t || 0) - (a.t || 0))
        .slice(0, 40)
        .map(([id]) => id);
      if (!ids.length) return false;
      const libs = await store.get(ids.map(L.libKey));
      batch = [];
      for (const id of ids) {
        const rec = libs[L.libKey(id)];
        const surelyMusic = rec && oldMusic(memory.get(id)) && !lessonTitle(rec) && (musicChannel(rec.channel) || MK.musicKind(rec.title, rec.channel) !== "other");
        if (rec && rec.title && !surelyMusic) batch.push({ id, title: rec.title, channel: rec.channel, duration: rec.durationText, meta: [rec.viewsText, rec.ageText].filter(Boolean).join(", ") });
        else recheckSkip.add(id);
        if (batch.length === BATCH) break;
      }
    }
    if (!batch.length) return false;
    running = true;
    const model = await getModel();
    try {
      const answer = stamp(await askOllama(batch, model, { kind: "re-sort" }), model, batch);
      for (const id of Object.keys(answer)) if (oldMusic(memory.get(id))) answer[id] = recheckedMusic(memory.get(id), answer[id]);
      const fresh = await writeModelResults(answer);
      notifyTab(null, Object.fromEntries(Object.entries(fresh).map(([id, v]) => [id, F.forModel(v, model)])));
      for (const v of batch) {
        seenOld.delete(v.id);
        if (!fresh[v.id] || oldScout(fresh[v.id]) || oldMusic(fresh[v.id])) recheckSkip.add(v.id); // no answer: don't ask forever
      }
    } catch (e) {
      log({ type: "error", kind: "re-sort", error: String(e.message || e) });
      if (!UNREACHABLE.test(String(e.message || e))) {
        for (const v of batch) {
          seenOld.delete(v.id);
          recheckSkip.add(v.id);
        }
      }
      return false;
    }
    return true;
  } finally {
    rechecking = false;
    if (running) {
      running = false;
      if (waiting.length) pump();
      else scheduleReview(REVIEW_REST_MS);
    }
  }
}

// ---------- Scout's vote under the current rules ----------
// A 9 or 10 needs Scout and Sage to agree under the same rules. Videos
// Sage re-checked carry Scout's vote from older rules (fastPv < 3), so
// Scout looks at the ones Sage now rates high or top again, card only,
// 12 at a time. Only Scout's vote (fast*) is written; Sage's kind,
// quality, goals and themes stay. To spare model swaps it waits for a
// full batch, or for Sage to have nothing left.
const needsScoutVote = (v) => {
  if (!v || v.user || !v.refined || (v.pv || 1) < F.PROMPT_VERSION || (v.fastPv || 1) >= F.PROMPT_VERSION) return false;
  const shown = F.capScore(v);
  return F.GROWTH.includes(shown.kind) && (shown.quality === "high" || shown.quality === "top");
};
const voteSkip = new Set();
let voting = false;
async function scoutVote(anyCount) {
  if (running || voting || waiting.length || aiDownSince) return false;
  voting = true;
  try {
    await memoryLoaded;
    const ids = [...memory.entries()]
      .filter(([id, v]) => needsScoutVote(v) && !voteSkip.has(id))
      .sort(([, a], [, b]) => (b.score || 0) - (a.score || 0))
      .slice(0, 40)
      .map(([id]) => id);
    if (!ids.length || (!anyCount && ids.length < BATCH)) return false;
    const libs = await store.get(ids.map(L.libKey));
    const batch = [];
    for (const id of ids) {
      const rec = libs[L.libKey(id)];
      if (rec && rec.title) batch.push({ id, title: rec.title, channel: rec.channel, duration: rec.durationText, meta: [rec.viewsText, rec.ageText].filter(Boolean).join(", ") });
      else voteSkip.add(id);
      if (batch.length === BATCH) break;
    }
    if (!batch.length) return false;
    running = true;
    const model = await getModel();
    let answer = {};
    try {
      answer = stamp(await askOllama(batch, model, { kind: "scout-vote" }), model, batch);
    } catch (e) {
      log({ type: "error", kind: "scout-vote", error: String(e.message || e) });
      // With Ollama closed they're asked again once it's back (aiBack).
      if (!UNREACHABLE.test(String(e.message || e))) for (const v of batch) voteSkip.add(v.id);
      return false;
    }
    const updated = {};
    for (const v of batch) {
      const a = answer[v.id];
      const cur = memory.get(v.id); // read again: you may have marked it meanwhile
      if (!a || !needsScoutVote(cur)) {
        voteSkip.add(v.id);
        continue;
      }
      updated[v.id] = F.capScore({
        ...cur,
        fast: a.music ? "music" : a.kind,
        fastScore: a.music ? null : a.score,
        fastQuality: a.quality || null,
        fastModel: model,
        fastPv: F.PROMPT_VERSION,
      });
    }
    if (Object.keys(updated).length) {
      await writeCache(updated);
      notifyTab(null, updated);
      log({ type: "scout-vote", videos: Object.keys(updated).length });
    }
    return true;
  } finally {
    voting = false;
    if (running) {
      running = false;
      if (waiting.length) pump();
      else scheduleReview(REVIEW_REST_MS);
    }
  }
}

// Videos scored before goals existed: the fast model names their broad
// goal, 12 at a time, when it has nothing else to do. Only the goal is
// taken from its answer; the saved kind and score stay.
const goalsSkip = new Set();
let goalsRunning = false;
async function backfillGoals() {
  if (running || goalsRunning || waiting.length) return false;
  await memoryLoaded;
  const ids = [...memory.entries()]
    .filter(([id, v]) => v && !v.goals && !v.music && !goalsSkip.has(id))
    .sort(([, a], [, b]) => (b.score || 0) - (a.score || 0))
    .slice(0, 60)
    .map(([id]) => id);
  if (!ids.length) return false;
  goalsRunning = true;
  try {
    const libs = await store.get(ids.map(L.libKey));
    const batch = [];
    for (const id of ids) {
      const rec = libs[L.libKey(id)];
      if (rec && rec.title) batch.push({ id, title: rec.title, channel: rec.channel, duration: rec.durationText });
      else goalsSkip.add(id);
      if (batch.length === BATCH) break;
    }
    if (!batch.length) return await backfillGoals.again(); // awaited, so its own finally runs first
    running = true;
    const model = await getModel();
    let answer = {};
    try {
      answer = await askOllama(batch, model, { kind: "goals" });
    } catch (e) {
      log({ type: "error", kind: "goals", error: String(e.message || e) });
    }
    const updated = {};
    for (const v of batch) {
      const goals = answer[v.id] && answer[v.id].goals;
      const cur = memory.get(v.id);
      if (goals && cur && !cur.goals) updated[v.id] = { ...cur, goals };
      else goalsSkip.add(v.id);
    }
    if (Object.keys(updated).length) await writeCache(updated);
    return true;
  } finally {
    goalsRunning = false;
    if (running) {
      running = false;
      scheduleReview(REVIEW_REST_MS);
    }
  }
}
backfillGoals.again = () => {
  goalsRunning = false;
  return backfillGoals();
};

// ---------- Fun, once more ----------
// Scout and Sage used to call every essay about a film, a game, a book or a
// painting fun, and Sage never looks at anything below 5, so that was final
// (Tom, 2026-12-24). The rules changed (judged in filter.js), and what the AI
// itself called fun before is asked once more, last of all: Scout its own,
// 12 at a time, then Sage the ones it settled. A video can only move up, to
// learn, make or think. The verdict it had stays with it (wasFun), so all can
// be put back at once (undoArtLook).
const calledFun = (v) =>
  !!v && F.modernKind(v.kind, v.goals) === "light" && !F.artSettled(v) && !v.user && !v.music && !v.rule && !v.quick &&
  !v.fromChannel && !v.byChannel && !v.checking;
const artSkip = new Set(); // no title known, or no answer
const artLeft = (sages) => [...memory.entries()].filter(([id, v]) => calledFun(v) && !!v.refined === sages && !artSkip.has(id));
async function artVideos(sages, size) {
  await memoryLoaded;
  const ids = artLeft(sages)
    .sort(([, a], [, b]) => (b.score || 0) - (a.score || 0) || (b.t || 0) - (a.t || 0))
    .map(([id]) => id);
  const videos = [];
  for (let i = 0; i < ids.length && videos.length < size; i += 60) {
    const some = ids.slice(i, i + 60);
    const libs = await store.get(some.map(L.libKey));
    for (const id of some) {
      const rec = libs[L.libKey(id)];
      if (!rec || !rec.title) artSkip.add(id);
      else if (videos.length < size) videos.push({ id, title: rec.title, channel: rec.channel, duration: rec.durationText, meta: [rec.viewsText, rec.ageText].filter(Boolean).join(", ") });
    }
  }
  return videos;
}
async function settleArt(videos, answer, model, sages) {
  const updated = {};
  const moved = [];
  for (const v of videos) {
    const a = answer[v.id];
    const cur = memory.get(v.id); // read again: you may have marked it meanwhile
    if (!a || !calledFun(cur) || !!cur.refined !== sages) {
      artSkip.add(v.id);
      continue;
    }
    if (a.music || !F.GROWTH.includes(a.kind)) {
      // Still fun: it keeps its score. fiction is true from now on only if
      // this look said learn or think and the words for plain talk didn't.
      const { fiction, ...same } = cur;
      updated[v.id] = { ...same, ...(a.fiction ? { fiction: true } : {}), art: F.ART_RULES };
      continue;
    }
    const goals = a.goals || cur.goals;
    const themes = a.themes || cur.themes;
    // Sage's own keep Scout's call beside them, and that they were checked.
    const kept = {};
    if (sages) for (const k of ["fast", "fastScore", "fastQuality", "fastModel", "fastPv", "second", "deep", "page", "thumbnail"]) if (k in cur) kept[k] = cur[k];
    updated[v.id] = {
      ...F.judged({ ...kept, ...a, ...(goals ? { goals } : {}), ...(themes ? { themes } : {}), model, ...(sages ? { refined: model } : {}), pv: F.PROMPT_VERSION }, v.title),
      wasFun: cur,
    };
    if (updated[v.id].kind === "light") updated[v.id] = { ...cur, fiction: true, art: F.ART_RULES }; // its old themes say plain talk
    else moved.push(v.id);
  }
  if (Object.keys(updated).length) await writeCache(updated);
  if (moved.length) notifyTab(null, Object.fromEntries(moved.map((id) => [id, memory.get(id)])));
  log({ type: "art-look", model, asked: videos.length, changed: moved.length, left: artLeft(sages).length });
}
let artLooking = false;
async function artLook() {
  if (running || artLooking || waiting.length || deepQueue.size || aiDownSince) return false;
  artLooking = true;
  try {
    const batch = await artVideos(false, BATCH);
    if (!batch.length || running || waiting.length || deepQueue.size) return false;
    running = true;
    const model = await getModel();
    try {
      await settleArt(batch, stamp(await askOllama(batch, model, { kind: "art-look" }), model, batch), model, false);
    } catch (e) {
      log({ type: "error", kind: "art-look", error: String(e.message || e) });
      if (!UNREACHABLE.test(String(e.message || e))) for (const v of batch) artSkip.add(v.id);
      return false;
    }
    return true;
  } finally {
    artLooking = false;
    if (running) {
      running = false;
      if (waiting.length || deepQueue.size) pump();
      else scheduleReview(REVIEW_REST_MS);
    }
  }
}
async function nextArtLook() {
  const [video] = await artVideos(true, 1);
  return video ? { video, verdict: memory.get(video.id), tabId: null, art: true } : null;
}
async function sagesArtLook({ video, review }, signal) {
  const answer = await askOllama([video], review.model, { kind: "art-look", keepAlive: "10m", signal });
  if (signal.aborted) throw new Error("cancelled");
  await settleArt([video], stamp(answer, review.model, [video]), review.model, true);
}
// Everything the second look moved goes back to what it was, for good, and
// what still waits for its look won't get one. Your own marks since then stay.
async function undoArtLook() {
  await memoryLoaded;
  const back = {};
  const waits = {};
  for (const [id, v] of memory) {
    if (v && v.wasFun && !v.user) back[id] = { ...v.wasFun, art: F.ART_SAGE };
    else if (calledFun(v) || scoutsFun(v)) waits[id] = { ...v, art: F.ART_SAGE };
  }
  await writeCache({ ...back, ...waits });
  notifyTab(null, back);
  log({ type: "art-look-undone", videos: Object.keys(back).length });
  return { ok: true, videos: Object.keys(back).length };
}

// ---------- Maybe an essay ----------
// What Scout calls fun under the new rules is final, because Sage starts at
// 5, and some of it is a real essay (Tom's test, 2026-12-24). Sage looks once
// at the ones that may be (maybeEssay in filter.js), from the card, after
// everything else: of 55 essays Scout had left at fun it's asked about 29 and
// moves 17 up, and none of 85 plain reviews and recaps. Only upward, and
// wasFun keeps the way back, as above.
const scoutsFun = (v) =>
  !!v && F.modernKind(v.kind, v.goals) === "light" && F.artSettled(v) && v.art < F.ART_SAGE && !v.refined && !v.user && !v.music &&
  !v.rule && !v.quick && !v.fromChannel && !v.byChannel && !v.checking;
const notEssay = new WeakSet(); // verdicts that don't look like one (a new verdict is a new object)
const essaySkip = new Set(); // no answer
async function nextEssayLook() {
  await memoryLoaded;
  const seen = new Map([...seenNow.keys()].map((id, i) => [id, i + 1]));
  const left = [...memory.entries()]
    .filter(([id, v]) => scoutsFun(v) && !notEssay.has(v) && !essaySkip.has(id))
    .sort(([a, x], [b, y]) => (seen.get(b) || 0) - (seen.get(a) || 0) || (y.t || 0) - (x.t || 0));
  for (let i = 0; i < left.length; i += 60) {
    const some = left.slice(i, i + 60);
    const libs = await store.get(some.map(([id]) => L.libKey(id)));
    for (const [id, verdict] of some) {
      const rec = libs[L.libKey(id)];
      if (rec && rec.title && F.maybeEssay(verdict, rec.title, rec.channel)) {
        return { video: { id, title: rec.title, channel: rec.channel, duration: rec.durationText, meta: [rec.viewsText, rec.ageText].filter(Boolean).join(", ") }, verdict, tabId: null, essay: true };
      }
      notEssay.add(verdict);
    }
  }
  return null;
}
async function essayLook({ video, review }, signal) {
  const a = (await askOllama([video], review.model, { kind: "essay-look", keepAlive: "10m", signal }))[video.id];
  if (!a) throw new Error("no answer about this essay");
  if (signal.aborted) throw new Error("cancelled");
  const cur = memory.get(video.id); // read again: you may have marked it meanwhile
  if (!scoutsFun(cur)) return;
  const goals = a.goals || cur.goals;
  const themes = a.themes || cur.themes;
  const result = F.judged({
    ...a,
    ...(goals ? { goals } : {}),
    ...(themes ? { themes } : {}),
    model: review.model,
    refined: review.model,
    pv: F.PROMPT_VERSION,
    fast: cur.kind, // so it can't become a 9: that takes both AIs
    fastScore: cur.score,
    fastQuality: cur.quality || null,
    fastModel: cur.model,
    fastPv: cur.pv || 1,
  }, video.title, !!cur.fiction || F.SAYS_ESSAY.test(video.title));
  const moved = !result.music && F.GROWTH.includes(result.kind);
  await writeCache({ [video.id]: { ...(moved ? { ...result, wasFun: cur } : cur), art: F.ART_SAGE } });
  if (moved) notifyTab(null, { [video.id]: memory.get(video.id) });
  log({ type: "essay-look", id: video.id, model: review.model, moved });
}

// ---------- Go deeper: search words ----------
// The searches beside a video (deeper.js). Sage writes them once per video,
// after you've had it open for a while (home.js asks), and they're kept in a
// record of their own (go:<id>). Nothing is searched by itself: the page
// shows them as buttons that open a normal search. Scout doesn't write them:
// it often missed the subject (2026-12-25). Without Sage the page joins two
// of the video's themes instead.
const WORDS = "go:";
const wordsWanted = new Set(); // videos you have open, latest last
let wordsNow = false; // you pressed "Go deeper" and see the panel
const wordsSkip = new Set(); // no answer: not again until the browser restarts
const deeperOk = (rec, v) => !!rec && !!rec.title && !!v && !v.music && v.kind !== "music" && !L.tender({ ...rec, verdict: v });
// { words } when there are any, else whether Sage is going to write some.
async function deeperWords(id, now) {
  if (!id) return { words: null };
  await memoryLoaded;
  const saved = await store.get([L.libKey(id), WORDS + id]);
  const verdict = memory.get(id);
  const known = saved[WORDS + id];
  if (!deeperOk(saved[L.libKey(id)], verdict)) return { words: null };
  if (known && known.light === D.isLight(verdict)) return { words: known.words };
  const review = await getReview();
  if (wordsSkip.has(id) || !review.on || Date.now() < sageRestsUntil || review.model === (await getModel()) || !(await reviewModelInstalled(review.model))) return { words: null };
  wordsWanted.delete(id);
  wordsWanted.add(id);
  while (wordsWanted.size > 3) wordsWanted.delete(wordsWanted.values().next().value);
  if (now) wordsNow = true;
  pump();
  return { words: null, coming: true };
}
async function nextWords() {
  wordsNow = false; // the page asks again every few seconds while it waits
  for (const id of [...wordsWanted].reverse()) {
    const verdict = memory.get(id);
    const saved = await store.get([L.libKey(id), WORDS + id]);
    const rec = saved[L.libKey(id)];
    const known = saved[WORDS + id];
    if (deeperOk(rec, verdict) && !wordsSkip.has(id) && !(known && known.light === D.isLight(verdict))) {
      return { video: { id, title: rec.title, channel: rec.channel, themes: verdict.themes || [] }, verdict, tabId: null, words: true };
    }
    wordsWanted.delete(id);
  }
  return null;
}
async function writeWords({ video, verdict, review }, signal) {
  const light = D.isLight(verdict);
  const a = (await askOllama([video], review.model, { kind: "search-words", words: true, light, keepAlive: "10m", signal }))[video.id];
  if (signal.aborted) throw new Error("cancelled");
  const words = ((a && a.searches) || []).filter((w) => !L.tender({ title: w }));
  if (!words.length) throw new Error("no search words in the answer");
  await store.set({ [WORDS + video.id]: { words, light, model: review.model, t: Date.now() } });
  wordsWanted.delete(video.id);
}

// ---------- Kinds of music ----------
// The music page sorts songs into kinds (Tom, 2026-12-23) by quick rules
// on the title and channel (musickind.js). Scout names what the rules
// can't, once per video, 12 at a time, after everything else it has to do.
// The answer has its own record (mk:<id>), so the score is never touched;
// "other" is an answer too. Order on the page: your own pick (musicKind on
// the verdict), the rules, Scout.
const nameSkip = new Set(); // the rules know it, it's named, or it has no title
let naming = false;
async function nameMusic(anyCount) {
  if (running || naming || waiting.length || aiDownSince) return false;
  naming = true;
  try {
    const { myHome } = await browser.storage.sync.get({ myHome: false });
    if (!myHome) return false; // the only place that shows them
    await memoryLoaded;
    const ids = [...memory.entries()]
      .filter(([id, v]) => v && (v.music || v.kind === "music") && !(v.user && v.musicKind) && !nameSkip.has(id))
      .sort(([, a], [, b]) => (b.t || 0) - (a.t || 0))
      .map(([id]) => id);
    const batch = [];
    for (let i = 0; i < ids.length && batch.length < BATCH; i += 60) {
      const some = ids.slice(i, i + 60);
      const saved = await store.get(some.flatMap((id) => [L.libKey(id), MUSIC_KIND + id]));
      for (const id of some) {
        const rec = saved[L.libKey(id)];
        if (saved[MUSIC_KIND + id] || !rec || !rec.title || MK.musicKind(rec.title, rec.channel) !== "other") nameSkip.add(id);
        else if (batch.length < BATCH) batch.push({ id, title: rec.title, channel: rec.channel });
      }
    }
    if (!batch.length || (!anyCount && batch.length < BATCH)) return false;
    if (running || waiting.length) return false; // videos on screen came in meanwhile
    running = true;
    const model = await getModel();
    let answer = {};
    try {
      answer = await askOllama(batch, model, { kind: "music-kinds", music: true });
    } catch (e) {
      log({ type: "error", kind: "music-kinds", error: String(e.message || e) });
      if (!UNREACHABLE.test(String(e.message || e))) for (const v of batch) nameSkip.add(v.id);
      return false;
    }
    const out = {};
    for (const v of batch) {
      nameSkip.add(v.id); // no answer: not again until the browser restarts
      if (answer[v.id]) out[MUSIC_KIND + v.id] = { kind: answer[v.id].musicKind, model, t: Date.now() };
    }
    if (Object.keys(out).length) await store.set(out);
    return true;
  } finally {
    naming = false;
    if (running) {
      running = false;
      if (waiting.length) pump();
      else scheduleReview(REVIEW_REST_MS);
    }
  }
}

// Start reviewing a while after the browser starts, even with no YouTube tab.
setTimeout(() => pump(), REVIEW_IDLE_MS);

async function reviewStatus() {
  const review = await getReview();
  await memoryLoaded;
  let left = 0;
  let done = 0;
  for (const v of memory.values()) {
    if (wantsReview(v)) left++;
    else if (v && v.refined) done++;
  }
  const before = reviewInstalled.ok;
  const installed = review.on ? await reviewModelInstalled(review.model, true) : false;
  // Just downloaded, with a page open that asks for nothing new: start now.
  if (installed && !before && left) scheduleReview(REVIEW_REST_MS);
  const reviewing = !!(runningDeep && runningDeep.item && runningDeep.item.tabId === null);
  let phase;
  let startsInMs = null;
  if (!review.on) phase = "off";
  else if (reviewing) phase = activity.state === "starting" ? "loading" : "working";
  else if (!left) phase = "done";
  else {
    phase = "waiting";
    if (activity.state === "waiting" && activity.until) startsInMs = Math.max(0, activity.until - Date.now());
  }
  return { ...review, phase, startsInMs, activity, installed, noRoom: Date.now() < sageRestsUntil, problem: reviewInstalled.problem, found: reviewInstalled.name, tooBig: reviewInstalled.tooBig, done, left, running: !!(runningDeep && runningDeep.item && runningDeep.item.tabId === null) };
}

// ---------- Your adjustments ----------
// The badge's −/+ and menu: nudge the score, hide a video or a whole
// channel, set the kind, go back to the AI's score, or undo. Only −/+ and
// the kind teach the word model and the prompt; hiding teaches nothing. The AI's own
// verdict is kept under "ai" so "Back to the AI's score" works.
const blockKey = (channel) => `block:${String(channel || "").trim().toLowerCase()}`;
const aiPart = (v) => {
  if (!v) return null;
  if (v.ai) return v.ai;
  if (v.user) return v.aiScore != null ? { score: v.aiScore, ...(v.kind ? { kind: v.kind } : {}) } : null;
  const { t, checking, ...rest } = v;
  return rest;
};
const clampScore = (n) => Math.max(0, Math.min(10, Math.round(n)));

// The record of a mark (fb:<id>), so it can be put back if a score is lost.
// Hiding teaches nothing: its record has no vote, so the prompt skips it.
function markRecord(video, verdict, vote) {
  const kind = verdict.user === "kind" ? (verdict.music ? "music" : verdict.kind) : null;
  if (!vote && !kind && verdict.user !== "hide") return null;
  return {
    ...video,
    vote,
    ...(kind ? { kind } : {}),
    ...(kind === "music" && verdict.musicKind ? { musicKind: verdict.musicKind } : {}),
    action: verdict.user,
    aiScore: verdict.aiScore,
    ...(verdict.userScore != null ? { userScore: verdict.userScore } : {}),
    at: new Date().toISOString(),
  };
}
// The vote a mark teaches, the same way adjust() decides it.
function voteFor(verdict) {
  if (!verdict || verdict.user === "hide" || verdict.music) return null;
  const clear = Q.labelForScore(verdict.score);
  if (verdict.user === "up" || verdict.user === "down") return clear || (verdict.user === "up" ? "good" : "junk");
  return clear;
}

async function saveAdjusted(video, verdict, vote, weight = 3) {
  await writeCache({ [video.id]: verdict });
  const record = markRecord(video, verdict, vote);
  if (record) {
    await store.set({ [`fb:${video.id}`]: record });
    correctionsMemo = null;
  }
  backupSoon();
  if (vote) learn([video], { [video.id]: { ...verdict, user: vote } }, weight);
  log({ type: "feedback", vote: verdict.user, score: verdict.score, aiScore: verdict.aiScore, title: video.title, channel: video.channel });
}

async function channelVideos(channel) {
  const name = String(channel || "").trim().toLowerCase();
  const all = await store.get(null);
  return Object.entries(all)
    .filter(([k, r]) => k.startsWith(L.LIB) && r && String(r.channel || "").trim().toLowerCase() === name)
    .map(([, r]) => ({ id: r.id, title: r.title, channel: r.channel, verdict: all[cacheKey(r.id)] }));
}

// The verdict from before your mark, saved again. Music known by its title
// or channel never had a saved score, so only the mark's goes away.
async function putBack(id, verdict) {
  if (!(verdict.rule && verdict.music && !verdict.user)) return writeCache({ [id]: verdict });
  await store.remove(cacheKey(id));
  memory.delete(id);
}

async function adjust(msg, tabId) {
  const video = msg.video || {};
  const { action } = msg;
  if (!video.id && action !== "unhideChannel") return { error: "no video" };
  const cur = video.id ? (await readCache([video.id]))[video.id] || musicByRule(video) : null;
  const ai = aiPart(cur);
  const base = { ...(ai || {}), ai, aiScore: ai ? ai.score : undefined };
  delete base.quick;
  delete base.refined; // your mark, not a model's: the AI's stays under "ai"
  let verdict;

  if (action === "nudge") {
    const delta = msg.delta > 0 ? 1 : -1;
    // Counted from what the badge showed, which may be the shared list's.
    // Raising a hidden video brings it back, so that counts from the AI's
    // score, not from the 1 that hiding gave it.
    const back = delta > 0 && cur && cur.user === "hide";
    const seen = (back ? ai : cur) || (await sharedGuesses([video.id]))[video.id];
    const score = clampScore(((seen && seen.score) ?? 5) + delta);
    const kind = seen && (seen.music ? "music" : seen.kind); // music stays music
    verdict = { ...base, ...(kind ? { kind } : {}), score, user: delta > 0 ? "up" : "down", userScore: score };
    if (seen && seen.themes) verdict.themes = seen.themes;
    if (seen && seen.goals) verdict.goals = seen.goals;
    delete verdict.music;
    const clear = Q.labelForScore(score);
    await saveAdjusted(video, verdict, clear || (delta > 0 ? "good" : "junk"), clear ? 2 : 1);
  } else if (action === "hide") {
    verdict = { ...base, score: Math.min((cur && cur.score) ?? 1, 1), user: "hide" };
    delete verdict.music;
    await saveAdjusted(video, verdict, null); // hiding teaches nothing: you hide for many reasons
  } else if (action === "kind") {
    if (!(msg.kind in F.KINDS)) return { error: "unknown kind" };
    // Your own kind of music ("jazz") comes with kind: "music".
    if (msg.musicKind && (msg.kind !== "music" || !MK.isKind(msg.musicKind))) return { error: "unknown kind of music" };
    const keepScore = cur && cur.userScore != null;
    if (msg.kind === "music") verdict = { ...base, ...F.MUSIC, user: "kind", ...(msg.musicKind ? { musicKind: msg.musicKind } : {}) };
    else {
      const score = keepScore ? cur.userScore : F.KINDS[msg.kind].scores[1];
      verdict = { ...base, kind: msg.kind, score, user: "kind", ...(keepScore ? { userScore: score } : {}) };
      delete verdict.music;
    }
    if (cur && cur.themes) verdict.themes = cur.themes;
    if (cur && cur.goals) verdict.goals = cur.goals;
    await saveAdjusted(video, verdict, verdict.music ? null : Q.labelForScore(verdict.score), 3);
  } else if (action === "reset") {
    await store.remove(`fb:${video.id}`);
    correctionsMemo = null;
    if (ai && (ai.kind || ai.music || ai.score != null)) {
      verdict = { ...ai };
      if (cur && cur.themes && !verdict.themes) verdict.themes = cur.themes;
      if (cur && cur.goals && !verdict.goals) verdict.goals = cur.goals;
      await putBack(video.id, verdict);
    } else {
      // No AI score was kept (an old vote): score it again.
      await store.remove(cacheKey(video.id));
      memory.delete(video.id);
      verdict = { score: 5, quick: F.OLD_MODEL };
    }
    log({ type: "feedback", vote: "reset", title: video.title, channel: video.channel });
    backupSoon(); // or the mark you took back stays in the backup
  } else if (action === "restore") {
    // Undo: the score and the mark's record both go back to what they were
    // (a record left saying "hide" would hide the video again on restore).
    const previous = msg.previous ? { ...msg.previous } : null;
    if (previous) delete previous.checking; // a check that was running isn't anymore
    const record = previous && previous.user && !previous.byChannel ? markRecord(video, previous, voteFor(previous)) : null;
    if (record) await store.set({ [`fb:${video.id}`]: record });
    else await store.remove(`fb:${video.id}`);
    correctionsMemo = null;
    backupSoon();
    if (previous) {
      verdict = previous;
      await putBack(video.id, verdict);
    } else {
      await store.remove(cacheKey(video.id));
      memory.delete(video.id);
      verdict = null;
    }
  } else if (action === "hideChannel") {
    const channel = video.channel;
    if (!channel || !channel.trim()) return { error: "no channel" };
    await store.set({ [blockKey(channel)]: { channel, at: Date.now() } });
    const hidden = {};
    for (const v of await channelVideos(channel)) {
      const before = v.verdict || null;
      if (before && before.user && before.user !== "hide") continue; // your own marks stay
      const a = aiPart(before);
      hidden[v.id] = { ...(a || {}), ai: a, aiScore: a ? a.score : undefined, score: 0, user: "hide", byChannel: true };
      delete hidden[v.id].music;
      delete hidden[v.id].quick;
    }
    if (!hidden[video.id]) hidden[video.id] = { ...base, score: 0, user: "hide", byChannel: true };
    await writeCache(hidden);
    log({ type: "feedback", vote: "hide channel", channel, videos: Object.keys(hidden).length });
    if (tabId != null) notifyTab(tabId, hidden);
    return { verdict: hidden[video.id], channelHidden: Object.keys(hidden).length };
  } else if (action === "unhideChannel") {
    const channel = msg.channel || video.channel;
    await store.remove(blockKey(channel));
    const back = {};
    for (const v of await channelVideos(channel)) {
      if (!v.verdict || !v.verdict.byChannel) continue;
      if (v.verdict.ai) back[v.id] = { ...v.verdict.ai };
      else {
        await store.remove(cacheKey(v.id));
        memory.delete(v.id);
        back[v.id] = { score: 5, quick: F.OLD_MODEL };
      }
    }
    await writeCache(Object.fromEntries(Object.entries(back).filter(([, v]) => !v.quick)));
    log({ type: "feedback", vote: "unhide channel", channel });
    if (tabId != null) notifyTab(tabId, back);
    return { verdict: video.id ? back[video.id] || null : null, channelShown: Object.keys(back).length };
  } else {
    return { error: "unknown action" };
  }
  return { verdict };
}

async function hideBlocked(videos, known, old) {
  const blocked = await blockedVerdicts(videos.filter((v) => !(known[v.id] && known[v.id].user)));
  if (!Object.keys(blocked).length) return;
  for (const id of Object.keys(blocked)) delete old[id];
  Object.assign(known, blocked);
  await writeCache(blocked);
}

// Videos from channels you hid are hidden before anything else.
async function blockedVerdicts(videos) {
  const names = [...new Set(videos.map((v) => v.channel).filter((c) => c && c.trim()))];
  if (!names.length) return {};
  const blocks = await store.get(names.map(blockKey));
  const out = {};
  for (const v of videos) {
    if (v.channel && blocks[blockKey(v.channel)]) out[v.id] = { score: 0, user: "hide", byChannel: true };
  }
  return out;
}

// "Re-score": forget Scout's scores so they're done again. Your own marks
// and Sage's scores stay; they're never redone.
async function rescoreAll() {
  await memoryLoaded;
  const all = await store.get(null);
  const drop = Object.keys(all).filter((k) => isScoreKey(k) && !(k.startsWith(`s${SCORE_VERSION}:`) && keeps(all[k])));
  await store.remove(drop);
  for (const k of drop) {
    const m = k.match(/^s\d+:(.+)$/);
    if (m) memory.delete(m[1]);
  }
  deepQueue.clear();
  log({ type: "cache-cleared", kept: Object.keys(all).filter((k) => k.startsWith(`s${SCORE_VERSION}:`) && keeps(all[k])).length });
  return { ok: true };
}
const keeps = (v) => !!v && (!!v.user || !!v.refined);

// Your marks are also kept in "fb:" records. If a saved score lost one
// (an older "Re-score" wiped them), it's put back from there.
async function restoreMarks(read = store.get(null)) {
  await memoryLoaded;
  const all = await read;
  const back = {};
  for (const [k, fb] of Object.entries(all)) {
    if (!k.startsWith("fb:") || !fb || !fb.id) continue;
    const cur = memory.get(fb.id);
    if (cur && cur.user) continue;
    const ai = cur && !cur.quick ? aiPart(cur) : null;
    const base = { ...(ai || {}), ai, aiScore: fb.aiScore ?? (ai ? ai.score : undefined) };
    delete base.refined;
    delete base.quick;
    const fbKind = F.modernKind(fb.kind, ai && ai.goals); // "deep"/"gaming" from before 0.28.0
    if (fbKind === "music") {
      back[fb.id] = { ...base, ...F.MUSIC, user: "kind", ...(MK.isKind(fb.musicKind) ? { musicKind: fb.musicKind } : {}) };
    } else if (fbKind && F.KINDS[fbKind]) {
      const score = fb.userScore ?? F.KINDS[fbKind].scores[1];
      back[fb.id] = { ...base, kind: fbKind, score, user: "kind", ...(fb.userScore != null ? { userScore: score } : {}) };
    } else if (fb.userScore != null && (fb.action === "up" || fb.action === "down")) {
      back[fb.id] = { ...base, score: fb.userScore, userScore: fb.userScore, user: fb.action };
    } else if (fb.action === "hide") {
      back[fb.id] = { ...base, score: 1, user: "hide" };
    } else if (fb.vote === "good" || fb.vote === "junk") {
      back[fb.id] = { ...base, score: USER_SCORE[fb.vote], user: fb.vote };
    }
  }
  if (Object.keys(back).length) {
    await writeCache(back);
    log({ type: "marks-restored", videos: Object.keys(back).length });
  }
  return back;
}
const marksRestored = restoreMarks(firstRead).catch((e) => console.warn("restore marks", e));

// ---------- Backup ----------
// A copy of everything worth keeping (scores, your marks, the library,
// what you watched, hidden channels) goes to
// Downloads/better-youtube/backup.json: twice a day, and a few minutes after
// you mark a video. Firefox wipes an add-on's storage when it's removed,
// and an add-on loaded as "temporary" is removed on every restart. The
// panel can load the file back ("importBackup").
//
// Each account has its own files, named after it (Tom, 2026-12-23):
// backup-<account>.json. The backup.json from before accounts isn't
// written any more once someone has signed in, and can still be restored.
const BACKUP_DIR = "better-youtube";
const backupFiles = (label, day) => {
  const who = label ? `-${label}` : "";
  // The dated copy first, see makeBackup.
  return {
    main: [`${BACKUP_DIR}/backups/backup${who}-${day}.json`, `${BACKUP_DIR}/backup${who}.json`],
    newStart: [`${BACKUP_DIR}/backups/backup-new-start${who}-${day}.json`, `${BACKUP_DIR}/backup-new-start${who}-${day}.json`],
  };
};
const BACKUP_EVERY_MS = 12 * 3600 * 1000;
const keepInBackup = (k) => k.startsWith(`s${SCORE_VERSION}:`) || k === "share" || k === "shareSent" || /^(lib|watch|fb|block|mk|go|ch\d+):/.test(k);
let installInfo = { temporary: false, reason: null };
if (browser.runtime.onInstalled) {
  browser.runtime.onInstalled.addListener((d) => {
    installInfo = { temporary: !!d.temporary, reason: d.reason, previousVersion: d.previousVersion || null };
    log({ type: "installed", version: browser.runtime.getManifest().version, ...installInfo });
    // Which browser and version, so a minimum version can be checked.
    if (browser.runtime.getBrowserInfo) {
      browser.runtime.getBrowserInfo().then((b) => log({ type: "browser", name: b.name, version: b.version, buildID: b.buildID })).catch(() => {});
    }
    store.set({ install: { ...installInfo, at: Date.now() } });
  });
}

// One at a time. Two at the same moment wrote to the same files, and one of
// Tom's two backup files was gone afterwards (2026-12-24): Firefox deletes
// the file a download was to replace when that download fails.
let backupTurn = Promise.resolve();
function backup(reason = "scheduled") {
  const job = () =>
    makeBackup(reason).catch((e) => {
      log({ type: "error", kind: "backup", error: String((e && e.message) || e) });
      return { ok: false, error: String((e && e.message) || e) };
    });
  return (backupTurn = backupTurn.then(job));
}
// Switching account restarts the background: let a running backup finish.
BYT_ACCOUNT.busy = () => backupTurn;

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const FILE_WAIT_MS = 60000;
// Saves one file and comes back only when it's there, whole.
async function saveFile(url, size, filename) {
  const id = await browser.downloads.download({ url, filename, conflictAction: "overwrite", saveAs: false });
  for (const until = Date.now() + FILE_WAIT_MS; ; await pause(100)) {
    const [file] = await browser.downloads.search({ id });
    if (!file) throw new Error(`${filename}: the browser lost track of it`);
    if (file.state === "interrupted") throw new Error(`${filename}: ${file.error || "stopped halfway"}`);
    if (file.state === "complete") {
      if (file.exists === false || (file.fileSize >= 0 && file.fileSize !== size)) throw new Error(`${filename}: not whole`);
      return;
    }
    if (Date.now() > until) throw new Error(`${filename}: took too long`);
  }
}

async function makeBackup(reason) {
  if (!browser.downloads || typeof URL.createObjectURL !== "function") return { ok: false, error: "no downloads" };
  const all = await store.get(null);
  const data = Object.fromEntries(Object.entries(all).filter(([k]) => keepInBackup(k)));
  const videos = Object.keys(data).filter((k) => k.startsWith(L.LIB)).length;
  const marks = Object.keys(data).filter((k) => k.startsWith("fb:")).length;
  if (!videos && !marks) {
    if (all.backupUnfinished) await store.remove("backupUnfinished");
    return { ok: false, error: "nothing to back up" };
  }
  // Never let a smaller library (after data was lost) overwrite a good
  // backup: then it goes to a separate file. A dated copy is also kept
  // for each day.
  // After a fresh start (storage was empty: the add-on was removed), the
  // main file is left alone until you restore it on the welcome page or
  // press "Back up now" yourself. (Letting a new library take over once it
  // grew big could still bury a good backup that was never restored.)
  const { lastBackupVideos = 0, backupMainOk = false } = await store.get({ lastBackupVideos: 0, backupMainOk: false });
  const fresh = !backupMainOk && reason !== "you asked";
  const shrunk = fresh || videos < lastBackupVideos * 0.5;
  const day = new Date().toISOString().slice(0, 10);
  const who = await BYT_ACCOUNT.info();
  const files = backupFiles(who.label, day)[shrunk ? "newStart" : "main"];
  const body = JSON.stringify({ app: "better-youtube", version: browser.runtime.getManifest().version, at: new Date().toISOString(), ...(who.signedIn ? { account: { key: who.key, label: who.label } } : {}), data });
  const blob = new Blob([body], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  // Replacing a file can lose the old one (see above), so they're replaced
  // one after the other, the second only when the first is there, whole: at
  // every moment one of them is good. Cut off halfway (the browser closed, a
  // new version was loaded), it's made again at the next start.
  // The file the last one stopped at may be gone or broken, and then the
  // other is the only good one: so that one waits for its turn.
  const stoppedAt = all.backupUnfinished && all.backupUnfinished.file;
  if (stoppedAt === files[1]) files.reverse();
  const saved = [];
  let writing = null;
  try {
    for (const filename of files) {
      writing = filename;
      await store.set({ backupUnfinished: { at: Date.now(), file: filename } });
      try {
        await saveFile(url, blob.size, filename);
      } catch (e) {
        log({ type: "error", kind: "backup", error: `${String(e.message || e)}, trying once more` });
        await pause(500);
        await saveFile(url, blob.size, filename);
      }
      saved.push(filename);
    }
    await store.set({ lastBackup: Date.now(), ...(shrunk ? {} : { lastBackupVideos: videos, backupMainOk: true }) });
    await store.remove("backupUnfinished");
    log({ type: "backup", reason, videos, marks, bytes: blob.size, files });
    return { ok: true, videos, marks, files };
  } catch (e) {
    const error = String(e.message || e);
    log({ type: "error", kind: "backup", error, saved });
    // On a full disk this can fail too; the note from before the writing stays then.
    await store.set({ backupUnfinished: { at: Date.now(), failed: true, file: writing } }).catch(() => {});
    return { ok: false, error, saved };
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), FILE_WAIT_MS);
  }
}

// Data that survived from before (the library wasn't empty when the
// add-on started) may update the main backup file.
// Decided once per storage: the background restarts many times a day, and
// by the second start a wiped library already has a few new videos in it
// (found by the 0.28.0 check: that overwrote a good backup.json).
firstRead.then((all) => {
  if ("backupMainOk" in all) return;
  store.set({ backupMainOk: Object.keys(all).some((k) => k.startsWith(L.LIB)) });
});

async function backupIfDue() {
  const { lastBackup = 0 } = await store.get({ lastBackup: 0 });
  if (Date.now() - lastBackup > BACKUP_EVERY_MS) await backup();
  else await finishBackup();
}
// One that was cut off is made again at once; one that failed (a full disk,
// for example) after ten minutes at the earliest.
async function finishBackup() {
  await backupTurn;
  const { backupUnfinished: cut = null } = await store.get({ backupUnfinished: null });
  if (cut && (!cut.failed || Date.now() - cut.at > 10 * 60000)) await backup("cut off before");
}
let markBackupTimer = null;
// Firefox stops the background soon after the last YouTube tab closes,
// and a plain timer dies with it. So the "backup due" time is saved, an
// alarm (which wakes the background) is set for it, and it's checked
// again whenever the background starts.
const MARK_BACKUP_DELAY_MS = 3 * 60000;
function backupSoon() {
  if (globalThis.BYT_REVIEW_TIMING) return; // tests
  const at = Date.now() + MARK_BACKUP_DELAY_MS;
  store.set({ backupDueAt: at });
  if (browser.alarms) browser.alarms.create("backup-marks", { when: at });
  clearTimeout(markBackupTimer);
  markBackupTimer = setTimeout(runDueBackup, MARK_BACKUP_DELAY_MS);
}
// The timer and the alarm come at the same moment: one after the other, so
// the second finds nothing due any more.
let dueTurn = Promise.resolve();
function runDueBackup() {
  return (dueTurn = dueTurn.then(dueBackup, dueBackup));
}
async function dueBackup() {
  const { backupDueAt = 0, backupUnfinished: cut = null } = await store.get({ backupDueAt: 0, backupUnfinished: null });
  if (!backupDueAt || Date.now() < backupDueAt - 1000) return;
  await store.set({ backupDueAt: 0, backupUnfinished: { at: Date.now(), ...(cut && cut.file ? { file: cut.file } : {}) } });
  await backup("your marks");
}
if (!globalThis.BYT_REVIEW_TIMING) {
  if (browser.alarms) {
    browser.alarms.create("backup-check", { periodInMinutes: 30 });
    browser.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === "backup-marks") runDueBackup().catch(() => {});
      if (alarm.name === "backup-check") backupIfDue().catch(() => {});
    });
  }
  // A backup that was due while the background was stopped runs now.
  setTimeout(() => runDueBackup().then(finishBackup).catch(() => {}), 5000);
  setTimeout(() => backupIfDue().catch(() => {}), 2 * 60000);
}

// Loads a backup file's contents back. Nothing you have now is lost: a
// saved score only replaces yours when the backup has your mark or Sage's
// check and yours doesn't; library and watch records are merged.
//
// A backup made by another account isn't mixed in without asking: the
// first answer is { otherAccount: true, from, to }, and the welcome page
// sends it again with sure: true. Backups from before accounts are the
// first account's (the owner's).
async function importBackup(file, sure) {
  const data = file && file.app === "better-youtube" && file.data;
  if (!data || typeof data !== "object") {
    log({ type: "backup-restore-refused", app: file && file.app });
    return { ok: false, error: "not a Sprout backup" };
  }
  const who = await BYT_ACCOUNT.info();
  const from = file.account || null;
  if (!sure && who.signedIn && (from ? from.key !== who.key : !who.owner)) {
    return { ok: false, otherAccount: true, from: from ? from.label : "", to: who.label };
  }
  if (from && !who.signedIn) await BYT_ACCOUNT.claim(from);
  log({ type: "backup-restore-start", records: Object.keys(data).length, savedAt: file.savedAt || file.at || null });
  try {
    return await importBackupData(data);
  } catch (e) {
    log({ type: "bug", where: "restore", message: String(e.message || e).slice(0, 300), stack: String(e.stack || "").slice(0, 600) });
    return { ok: false, error: String(e.message || e) };
  }
}

async function importBackupData(data) {
  await memoryLoaded;
  const all = await store.get(null);
  const out = {};
  const scores = {};
  // Per kind of record: in the file, restored (was missing or worse here),
  // already here (kept as it is, or merged without losing anything).
  const kindOf = (k) =>
    /^s\d+:/.test(k) ? "scores" : k.startsWith(L.LIB) ? "videos" : k.startsWith(L.WATCH) ? "watched" : k.startsWith("fb:") ? "marks" : "other";
  const counts = {};
  const count = (k, what) => {
    const c = (counts[kindOf(k)] ||= { inFile: 0, restored: 0, alreadyHere: 0 });
    c.inFile++;
    if (what) c[what]++;
  };
  for (const [k, v] of Object.entries(data)) {
    if (!keepInBackup(k) && !/^s\d+:/.test(k)) continue;
    // What was shared goes with the backup's own place on the list, not
    // with one joined since.
    if (k === "shareSent" && all.share) continue;
    const m = k.match(/^s\d+:(.+)$/);
    if (m) {
      const cur = all[cacheKey(m[1])];
      const better = v && (v.user || v.refined) && !(cur && (cur.user || (cur.refined && !v.user)));
      if (!cur || better) {
        scores[m[1]] = v;
        count(k, "restored");
      } else count(k, "alreadyHere");
    } else if (k.startsWith(L.LIB) && all[k]) {
      const a = all[k];
      out[k] = {
        ...v,
        ...a,
        firstSeen: Math.min(a.firstSeen || Infinity, v.firstSeen || Infinity),
        seenCount: Math.max(a.seenCount || 0, v.seenCount || 0),
      };
      count(k, "alreadyHere");
    } else if (k.startsWith(L.WATCH) && all[k]) {
      const a = all[k];
      out[k] = { ...v, ...a, maxPos: Math.max(a.maxPos || 0, v.maxPos || 0), opens: Math.max(a.opens || 0, v.opens || 0), done: !!(a.done || v.done) };
      count(k, "alreadyHere");
    } else if (!all[k]) {
      out[k] = v;
      count(k, "restored");
    } else count(k, "alreadyHere");
  }
  out.backupMainOk = true; // restored: the main backup file may be updated again
  await store.set(out);
  if (Object.keys(scores).length) await writeCache(scores);
  correctionsMemo = null;
  const restored = {
    ok: true,
    counts,
    // Older fields, as the welcome page read them before.
    scores: Object.keys(scores).length,
    records: Object.keys(out).filter((k) => k !== "backupMainOk").length,
  };
  log({ type: "backup-restored", counts });
  return restored;
}

// ---------- Your corrections ----------
// A thumbs up/down on a video overrides its score at once and is kept,
// with the AI's original score, as labelled data for tuning the prompt
// and for the shared database later.
const USER_SCORE = { good: 8, junk: 1 };

async function feedback(video, vote, aiScore) {
  if (!video || !video.id || !(vote in USER_SCORE)) return { error: "bad feedback" };
  const before = (await readCache([video.id]))[video.id] || {};
  const verdict = { score: USER_SCORE[vote], user: vote, aiScore };
  // Keep what the AI learned about the video: its kind and themes.
  if (before.kind) verdict.kind = before.kind;
  if (before.themes) verdict.themes = before.themes;
  if (before.goals) verdict.goals = before.goals;
  await writeCache({ [video.id]: verdict });
  await store.set({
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
    // Installed, but its last answer was an error: the corner says the AI
    // is off then, so the panel has to say why. (Not when that was before
    // it was downloaded or started: YouTube picks it up again by itself.)
    if (has && lastError && !/cancelled|not found|can't reach/.test(lastError)) {
      return { ok: false, problem: NO_ROOM.test(lastError) ? "memory" : "failing", detail: lastError.slice(0, 160), model, installed: names };
    }
    return { ok: has, problem: has ? null : "model", model, installed: names };
  } catch (e) {
    return { ok: false, problem: "offline", model };
  }
}

BYT_ACCOUNT.listen((msg, sender) => {
  const tabId = sender && sender.tab ? sender.tab.id : null;
  if (msg && msg.type === "lookup") {
    rememberSeen(msg.videos || [], msg.where || whereFrom(sender && (sender.url || (sender.tab && sender.tab.url))));
    return lookup(msg.videos || [], tabId);
  }
  if (msg && msg.type === "watch") return rememberWatch(msg.report);
  if (msg && msg.type === "watchVerdict") return watchVerdict(msg.id, msg.score);
  if (msg && msg.type === "library") return library(msg);
  if (msg && msg.type === "deeperWords") return deeperWords(msg.id, msg.now);
  if (msg && msg.type === "themes") return themes();
  if (msg && msg.type === "classify") return classify(msg.videos || [], tabId);
  if (msg && msg.type === "pageError") {
    log({ type: "bug", where: msg.where, kind: msg.kind, message: msg.message, stack: msg.stack });
    return Promise.resolve({ ok: true });
  }
  if (msg && msg.type === "makeWay") {
    makeWay();
    return Promise.resolve({ ok: true });
  }
  if (msg && msg.type === "aiUp") return aiUp().then((up) => ({ up }));
  if (msg && msg.type === "status") return status();
  if (msg && msg.type === "clearCache") return rescoreAll();
  if (msg && msg.type === "restoreMarks") return restoreMarks();
  if (msg && msg.type === "backup") return backup("you asked");
  if (msg && msg.type === "importBackup") return importBackup(msg.file, msg.sure);
  if (msg && msg.type === "accountInfo") return BYT_ACCOUNT.info();
  if (msg && msg.type === "accountName") return BYT_ACCOUNT.setName(msg.name, msg.byHand).then(BYT_ACCOUNT.info);
  if (msg && msg.type === "install") {
    return store.get({ install: null, lastBackup: 0, backupUnfinished: null }).then(({ install, lastBackup, backupUnfinished }) => ({
      ...(install || installInfo),
      lastBackup,
      backupFailed: !!(backupUnfinished && backupUnfinished.failed),
    }));
  }
  if (msg && msg.type === "benchmark") {
    return browser.storage.sync
      .get({ strictness: "balanced" })
      .then(({ strictness }) => benchmark(msg.models || [], strictness));
  }
  if (msg && msg.type === "adjust") return adjust(msg, tabId);
  if (msg && msg.type === "reviewStatus") return reviewStatus();
  if (msg && msg.type === "undoArtLook") return undoArtLook();
  if (msg && msg.type === "activity") {
    return Promise.resolve({ ...activity, queued: waiting.length, fullChecks: deepQueue.size });
  }
  if (msg && msg.type === "feedback") return feedback(msg.video, msg.vote, msg.aiScore);
  if (msg && msg.type === "getLog") {
    return Promise.all([logLoaded, store.get(null)]).then(([, all]) => ({
      entries: logEntries,
      corrections: Object.keys(all)
        .filter((k) => k.startsWith("fb:"))
        .map((k) => all[k]),
      version: browser.runtime.getManifest().version,
    }));
  }
  if (msg && msg.type === "clearLog") {
    logEntries = [];
    return store.set({ log: [] }).then(() => ({ ok: true }));
  }
  return undefined;
});

// Everyone who needed the first read has asked for it by now. It isn't kept:
// that would be the whole library in memory a second time.
firstRead = null;
