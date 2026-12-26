// Runs the real background script against a pretend browser, YouTube and
// Ollama, to test what happens between them.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = path.join(__dirname, "../extension/src");
const PAGE =
  '"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?x=1","languageCode":"en"}],' +
  '"shortDescription":"hello","category":"Education"';

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    if (signal && signal.aborted) return fail();
    const timer = setTimeout(resolve, ms);
    if (signal) signal.addEventListener("abort", () => (clearTimeout(timer), fail()));
  });
}

function area(store) {
  return {
    get: async (q) => {
      if (q === null) return { ...store };
      if (Array.isArray(q)) return Object.fromEntries(q.filter((k) => k in store).map((k) => [k, store[k]]));
      return Object.fromEntries(Object.entries(q).map(([k, d]) => [k, k in store ? store[k] : d]));
    },
    set: async (o) => void Object.assign(store, o),
    remove: async (keys) => [].concat(keys).forEach((k) => delete store[k]),
  };
}

// slow: which step of the full check takes long ("page", "transcript", "model").
function start({ changed = null, page = PAGE, local = {}, sync = {}, slow, kind = "light", deepKind = null, tags = null, noLines = false, down = null, saved = null, refuse = null, cardKind = {}, says = null, marked = null, plainFails = false, plainWaits = null, plainMisses = 0, words = "One\nTwo\nThree", side = {} } = {}) {
  const calls = [];
  const formats = [];
  const reviewOrder = [];
  let listener;
  const toYouTube = [];
  const asked = []; // with your cookies ("include") or signed out ("omit")
  const fetch = async (url, init = {}) => {
    url = String(url);
    if (/youtube\.com|ytimg/.test(url)) toYouTube.push(url);
    const step = async (name, ms = 1) => {
      calls.push(name);
      await sleep(slow === name ? 1500 : ms, init.signal);
    };
    if (down && down.now && url.includes("localhost:11434")) throw new TypeError("NetworkError when attempting to fetch resource.");
    if (url.includes("/api/version")) return { ok: true, json: async () => ({ version: "test" }) };
    if (url.includes("/api/chat")) {
      const body = JSON.parse(init.body);
      const withMarks = /This viewer's own verdicts/.test(body.messages[0].content);
      const refused = (refuse && refuse[body.model]) || (plainFails && !withMarks && "busy");
      if (refused) {
        calls.push(`refused:${body.model}`);
        return { ok: false, status: 500, text: async () => JSON.stringify({ error: refused }) };
      }
      if (/^You sort music videos/.test(body.messages[0].content)) {
        calls.push("music-kinds");
        const titles = body.messages[1].content.split("\n");
        const content = titles.map((l, i) => `v${i} ${(says && says[l.match(/"([^"]*)"/)[1]]) || "other"}`).join("\n");
        return { ok: true, json: async () => ({ message: { content } }) };
      }
      if (/Write three YouTube searches/.test(body.messages[0].content)) {
        calls.push(`search-words:${body.model}`);
        return { ok: true, json: async () => ({ message: { content: words } }) };
      }
      const asks = body.messages[0].content;
      const part = /mainly someone arguing/.test(asks) ? "argues" : /^You get a YouTube video/.test(asks) ? "opposite" : /In a public debate/.test(asks) ? "decent" : /what I should type/.test(asks) ? "search" : /argue FOR my view/.test(asks) ? "pick" : /clearly take this view/.test(asks) ? "fits" : null;
      if (part) {
        calls.push(`side-${part}`);
        const content = part in side ? (typeof side[part] === "function" ? side[part](asks) : side[part]) : "no";
        await sleep(1, init.signal);
        return { ok: true, json: async () => ({ message: { content } }) };
      }
      const deep = /full check of one video/.test(body.messages[0].content);
      if (body.model === "gemma4:e4b-it-qat") reviewOrder.push(body.messages[1].content.match(/v0: "([^"]*)"/)[1].toLowerCase());
      await step(deep ? "model" : `card:${body.model}`);
      formats.push(body.format ? "json" : "lines");
      const said = withMarks && marked ? marked : deep ? deepKind || kind : cardKind[body.model] || kind;
      if (!deep) calls.push(withMarks ? "with marks" : "without marks");
      if (!deep && !withMarks && plainWaits) await plainWaits;
      if (!body.format) {
        // Plain lines, as the prompt asks; a model that can't follow them babbles.
        const n = body.messages[1].content.match(/^v\d+:/gm).length;
        const lines = [...Array(n).keys()].map((i) => `v${i} ${said} history`).slice(!deep && !withMarks ? plainMisses : 0);
        if (deep) lines.push("themes: Roman History, roman history, Guitar!");
        const content = noLines ? "Sure! Here is what I think about these videos." : lines.join("\n");
        return { ok: true, json: async () => ({ message: { content } }) };
      }
      const keys = Object.keys(body.format.properties);
      const answer = (k) => (k === "themes" ? ["Roman History", "roman history", "Guitar!"] : k.startsWith("g") ? "history" : said);
      const content = !withMarks && plainMisses ? "{}" : JSON.stringify(Object.fromEntries(keys.map((k) => [k, answer(k)])));
      return { ok: true, json: async () => ({ message: { content } }) };
    }
    if (url.includes("timedtext")) {
      await step("transcript");
      const body = JSON.stringify({ events: [] });
      return { ok: true, text: async () => body, json: async () => JSON.parse(body) };
    }
    if (url.includes("/watch?v=")) {
      await step("page");
      asked.push(init.credentials);
      if (page === "offline") throw new TypeError("NetworkError when attempting to fetch resource.");
      if (page === "elsewhere") return { ok: false, status: 0, type: "opaqueredirect", text: async () => "" };
      return { ok: true, text: async () => page };
    }
    if (url.includes("ytimg")) return { ok: true, arrayBuffer: async () => new ArrayBuffer(4) };
    if (url.includes("/api/tags") && tags) return { ok: true, json: async () => ({ models: tags }) };
    return { ok: true, json: async () => ({ videos: [] }) };
  };
  const context = vm.createContext({
    BYT_REVIEW_TIMING: { idle: 0, rest: 0 },
    console, clearTimeout, AbortController, AbortSignal, btoa, fetch, URL, Blob,
    // Long rests (a minute after an error) don't keep the test run open.
    setTimeout: (f, ms) => (ms > 5000 ? setTimeout(f, ms).unref() : setTimeout(f, ms)),
    browser: {
      ...(saved ? { downloads: Array.isArray(saved) ? downloadsOf(saved) : saved } : {}),
      storage: { local: area(local), sync: area(sync), ...(changed ? { onChanged: { addListener: (f) => changed.push(f) } } : {}) },
      runtime: {
        getURL: (p) => p,
        getManifest: () => ({ version: "test" }),
        onMessage: { addListener: (f) => (listener = f) },
      },
      tabs: { sendMessage: async () => {} },
    },
  });
  for (const f of ["account.js", "filter.js", "library.js", "quick.js", "musickind.js", "deeper.js", "other.js", "background.js", "backup.js"]) {
    vm.runInContext(fs.readFileSync(path.join(SRC, f), "utf8"), context);
  }
  const send = (type, ...videos) => listener({ type, videos }, { tab: { id: 1 } });
  return { send, calls, asked, toYouTube, formats, local, sync, reviewOrder, listener: (...a) => listener(...a) };
}

// Saves every file at once, whole.
function downloadsOf(saved) {
  return {
    download: async (o) => saved.push(o.filename),
    search: async ({ id }) => [{ id, state: "complete", exists: true, fileSize: -1 }],
  };
}
// Firefox's own way with "overwrite": the file is replaced only at the end,
// two downloads to one place use one ".part" file, and one that fails takes
// the file that was there with it.
function firefoxDownloads(disk, { fails = () => false, ms = 5 } = {}) {
  const all = [];
  const parts = new Set();
  return {
    all,
    download: async ({ url, filename }) => {
      const d = { id: all.length + 1, filename, state: "in_progress", fileSize: -1, exists: false };
      all.push(d);
      const nth = all.filter((x) => x.filename === filename).length;
      (async () => {
        const size = (await (await require("node:buffer").resolveObjectURL(url)).arrayBuffer()).byteLength;
        parts.add(filename);
        await sleep(ms);
        if (!parts.delete(filename) || fails(filename, nth)) {
          delete disk[filename];
          Object.assign(d, { state: "interrupted", error: "FILE_FAILED" });
        } else {
          disk[filename] = size;
          Object.assign(d, { state: "complete", fileSize: size, exists: true });
        }
      })();
      return d.id;
    },
    search: async ({ id }) => all.filter((d) => d.id === id).map((d) => ({ ...d })),
  };
}

const video = (id) => ({ id, title: `Thing ${id}`, channel: `Channel ${id}` });

async function until(check) {
  for (let i = 0; i < 200 && !check(); i++) await sleep(5);
  assert.ok(check(), "timed out waiting");
}

for (const slow of ["page", "model"]) {
  test(`a full check makes way for on-screen videos while its ${slow} is slow`, async () => {
    // The full check disagrees with the card about hiding, so it opens the page.
    const app = start({ slow, deepKind: "junk:low" });
    await app.send("classify", video("a"));
    await until(() => app.calls.includes(slow));
    const before = Date.now();
    const { verdicts } = await app.send("classify", video("b"));
    assert.ok(Date.now() - before < 700, `waited ${Date.now() - before} ms`);
    assert.strictEqual(verdicts.b.score, 4);
    // The interrupted check is not lost: it starts over.
    await until(() => app.calls.filter((c) => c === slow).length >= 2);
  });
}

test("the AI makes way while the Sprout switch glides, and carries on after it", async () => {
  const changed = [];
  const app = start({ changed, slow: "model", deepKind: "junk:low" });
  const press = () => changed.forEach((f) => f({ myHome: { newValue: true } }, "sync"));
  await app.send("classify", video("a"));
  await until(() => app.calls.includes("model")); // a full check is under way
  const before = app.calls.length;
  press();
  const at = Date.now();
  await sleep(50);
  const asked = app.send("classify", video("b")).then(() => Date.now() - at);
  await sleep(1000);
  assert.strictEqual(app.calls.length, before); // stopped, and nothing new
  const took = await asked;
  assert.ok(took >= 1400 && took < 2500, `${took} ms`);
  await until(() => app.calls.filter((c) => c === "model").length >= 2); // it starts over

  // Reaching for the switch does the same, before the press.
  const calls = app.calls.length;
  await app.listener({ type: "makeWay" }, {});
  await sleep(1000);
  assert.strictEqual(app.calls.length, calls);
  await until(() => app.calls.length > calls);
});

test("scores from another model show at once but are scored again", async () => {
  const local = {
    "s6:old": { score: 8, t: 1 }, // saved before scores named their model
    "s6:voted": { score: 1, user: "junk", t: 1 },
    "s6:new": { score: 9, kind: "deep", model: "gemma4:x", t: 1 },
  };
  const app = start({ local, sync: { model: "gemma4:x" }, kind: "junk" });
  const answer = await app.send("lookup", video("old"), video("voted"), video("new"));
  assert.strictEqual(answer.quick.old.score, 8);
  assert.strictEqual(answer.verdicts.old, undefined);
  assert.strictEqual(answer.verdicts.voted.user, "junk");
  assert.strictEqual(answer.verdicts.new.score, 9);

  const again = await app.send("classify", video("old"), video("voted"), video("new"));
  assert.deepStrictEqual(app.calls.filter((c) => c.startsWith("card")), ["card:gemma4:x"]); // full checks may run too
  assert.strictEqual(again.verdicts.old.score, 1);
  assert.strictEqual(again.verdicts.old.kind, "junk");
  assert.strictEqual(local["s6:old"].model, "gemma4:x");
  assert.strictEqual(local["s6:voted"].score, 1);
});

test("scores sorted into a kind stay final on their model", async () => {
  const app = start({ local: { "s6:old": { score: 9, kind: "deep", t: 1 } }, sync: { model: "gemma3:4b" } });
  const { verdicts } = await app.send("classify", video("old"));
  assert.strictEqual(verdicts.old.score, 9);
  assert.deepStrictEqual(app.calls, []);
});

test("number scores from before kinds show at once, then get a kind", async () => {
  const app = start({ local: { "s6:old": { score: 6, t: 1 } }, kind: "gaming" });
  const looked = await app.send("lookup", video("old"));
  assert.strictEqual(looked.quick.old.score, 6);
  const { verdicts } = await app.send("classify", video("old"));
  assert.strictEqual(verdicts.old.kind, "light"); // "gaming" is fun now
  assert.strictEqual(verdicts.old.score, 4);
});

test("a channel's average never hides a video the AI hasn't seen", async () => {
  const junk = { n: 6, sum: 2, sumSq: 2 };
  const app = start({ local: { "ch7:channel a": junk, "s6:b": { score: 0, fromChannel: true, model: "gemma3:4b", t: 1 } }, sync: { model: "gemma3:4b" }, kind: "learn" });
  assert.strictEqual((await app.send("lookup", video("a"))).verdicts.a, undefined);
  assert.strictEqual((await app.send("classify", video("a"))).verdicts.a.kind, "learn");
  // Nor on "Growth only", which hides fun; elsewhere fun keeps its shortcut.
  const fun = { n: 6, sum: 24, sumSq: 96 };
  const look = async (strictness) => (await start({ local: { "ch7:channel a": { ...fun } }, sync: { model: "gemma3:4b", strictness } }).send("lookup", video("a"))).verdicts.a;
  assert.strictEqual(await look("strict"), undefined);
  assert.strictEqual((await look("balanced")).fromChannel, true);
  // One saved that way earlier shows its old score until Scout has seen it.
  assert.strictEqual((await app.send("lookup", video("b"))).quick.b.score, 0);
  assert.strictEqual((await app.send("classify", video("b"))).verdicts.b.kind, "learn");
});

test("a channel's average only counts for the model that gave it", async () => {
  const stats = { n: 6, sum: 48, sumSq: 384 };
  const same = start({ local: { "ch7:channel a": stats }, sync: { model: "gemma3:4b" } });
  assert.strictEqual((await same.send("lookup", video("a"))).verdicts.a.fromChannel, true);
  const other = start({ local: { "ch7:channel a": stats }, sync: { model: "gemma4:x" } });
  assert.strictEqual((await other.send("lookup", video("a"))).verdicts.a, undefined);
});

test("the library remembers what was seen and watched", async () => {
  const app = start({ kind: "deep" });
  const card = { ...video("a"), duration: "12:30", meta: "1.2M views, 3 days ago" };
  await app.send("classify", card);
  await app.listener({ type: "lookup", videos: [card] }, { tab: { id: 1 }, url: "https://www.youtube.com/" });
  await app.listener({ type: "lookup", videos: [card] }, { tab: { id: 1 }, url: "https://www.youtube.com/watch?v=x" });
  await app.listener({ type: "watch", report: { id: "a", opened: true, pos: 700, duration: 750, played: 690, title: "Thing a" } }, {});
  await app.listener({ type: "watch", report: { id: "z", opened: true, pos: 10, duration: 600, played: 10, title: "Direct", channel: "C", durationText: "10:00" } }, {});
  const all = await app.listener({ type: "library" }, {});
  const rec = app.local["lib:a"];
  assert.strictEqual(rec.durationSec, 750);
  assert.strictEqual(rec.views, 1200000);
  assert.strictEqual(JSON.stringify(rec.where), JSON.stringify({ home: 1, sidebar: 1 }));
  assert.strictEqual(app.local["watch:a"].done, true);
  assert.strictEqual(app.local["lib:z"].lastWhere, "direct");
  assert.strictEqual(all.total, 2);
  assert.strictEqual(all.items[0].id, "a"); // scored high, so first
  assert.strictEqual(all.items[0].verdict.kind, "learn"); // an answer "deep" is read as learn
  const unwatched = await app.listener({ type: "library", unwatchedOnly: true }, {});
  assert.strictEqual(unwatched.items.map((v) => v.id).join(), "z");
});

test("full checks save themes, and good videos rank them into goals", async () => {
  const app = start({ kind: "deep:high" });
  for (const id of ["a", "b"]) {
    const card = { ...video(id), duration: "20:00" };
    await app.send("lookup", card);
    await app.send("classify", card);
  }
  await until(() => app.local["s6:a"] && app.local["s6:a"].themes && app.local["s6:b"] && app.local["s6:b"].themes);
  assert.strictEqual(app.local["s6:a"].themes.join("|"), "roman history|guitar");
  await app.listener({ type: "watch", report: { id: "a", opened: true, pos: 1190, duration: 1200, played: 1190 } }, {});
  await app.listener({ type: "feedback", video: video("b"), vote: "good" }, {});
  assert.strictEqual(app.local["s6:b"].themes.length, 2); // a 👍 keeps the themes
  const { themes } = await app.listener({ type: "themes" }, {});
  assert.strictEqual(themes.length, 1);
  assert.strictEqual(themes[0].theme, "history");
  assert.strictEqual(themes[0].videos, 2);
  assert.strictEqual(themes[0].weight, 4 + 3); // watched (1+1+2) + liked (1+2)
  assert.strictEqual(themes[0].sub.map((t) => t.theme).join(), "guitar,roman history");
});

test("adjust: nudge, kind, hide, hide a channel, reset and undo", async () => {
  const local = { "s6:a": { score: 4, kind: "light", quality: "mid", model: "gemma4:e2b-it-qat", t: 1 } };
  const app = start({ local });
  const a = { id: "a", title: "Thing a", channel: "Chan" };
  const adjust = (m) => app.listener({ type: "adjust", video: a, ...m }, { tab: { id: 1 } });

  let { verdict } = await adjust({ action: "nudge", delta: 1 });
  assert.strictEqual(verdict.score, 5);
  assert.strictEqual(verdict.user, "up");
  assert.strictEqual(verdict.kind, "light");
  assert.strictEqual(verdict.ai.score, 4);
  assert.ok(app.local["fb:a"]);

  ({ verdict } = await adjust({ action: "kind", kind: "learn" }));
  assert.strictEqual(verdict.kind, "learn");
  assert.strictEqual(verdict.score, 5); // your own score stays

  const before = verdict;
  ({ verdict } = await adjust({ action: "hide" }));
  assert.strictEqual(verdict.user, "hide");
  ({ verdict } = await adjust({ action: "restore", previous: before }));
  assert.strictEqual(verdict.kind, "learn");

  ({ verdict } = await adjust({ action: "reset" }));
  assert.strictEqual(verdict.user, undefined);
  assert.strictEqual(verdict.score, 4);
  assert.strictEqual(verdict.kind, "light");
  assert.ok(!app.local["fb:a"]);

  // Hiding one video teaches nothing.
  const b = { id: "b", title: "Thing b", channel: "Other" };
  await app.listener({ type: "adjust", video: b, action: "hide" }, {});
  assert.ok(!app.local["fb:b"].vote && !app.local["fb:b"].kind); // a record to restore it, but no lesson

  // Hide the channel: seen videos and new ones from it.
  await app.send("lookup", a, { id: "c", title: "Thing c", channel: "Chan" });
  const res = await adjust({ action: "hideChannel" });
  assert.strictEqual(res.channelHidden, 2);
  assert.strictEqual(app.local["s6:c"].user, "hide");
  const fresh = await app.send("lookup", { id: "d", title: "New d", channel: "chan" });
  assert.strictEqual(fresh.verdicts.d.user, "hide");
  await app.listener({ type: "adjust", action: "unhideChannel", channel: "Chan" }, {});
  assert.strictEqual(app.local["s6:a"].kind, "light");
  assert.ok(!app.local["block:chan"]);
});

test("adjust: + on a video hidden by hand counts from the AI's score", async () => {
  const local = { "s6:a": { score: 7, kind: "learn", quality: "mid", pv: 3, model: "gemma4:e2b-it-qat", t: 1 } };
  const app = start({ local });
  const adjust = (m) => app.listener({ type: "adjust", video: { id: "a", title: "Thing a", channel: "Chan" }, ...m }, {});
  await adjust({ action: "hide" });
  let { verdict } = await adjust({ action: "nudge", delta: 1 });
  assert.strictEqual(verdict.score, 8);
  assert.strictEqual(verdict.user, "up");
  await adjust({ action: "hide" });
  ({ verdict } = await adjust({ action: "nudge", delta: -1 }));
  assert.strictEqual(verdict.score, 0); // lowering a hidden one doesn't bring it back
});

test("music known by its title shows on its own page and stays music when you mark it", async () => {
  const local = {
    "lib:m": { id: "m", title: "Some Band - Some Song (Official Video)", channel: "Some Band" },
    "lib:t": { id: "t", title: "How bridges are built", channel: "Bridges" },
  };
  const app = start({ local });
  const ask = async (id) => (await app.listener({ type: "watchVerdict", id }, {})).verdict;
  assert.strictEqual((await ask("m")).music, true);
  assert.strictEqual(await ask("t"), null);
  assert.strictEqual(await ask("nowhere"), null);
  const adjust = (m) => app.listener({ type: "adjust", video: local["lib:m"], ...m }, {});
  let { verdict } = await adjust({ action: "nudge", delta: 1 });
  assert.strictEqual(verdict.kind, "music");
  assert.strictEqual(verdict.user, "up");
  assert.strictEqual((await ask("m")).user, "up"); // the saved mark counts now
  ({ verdict } = await adjust({ action: "reset" }));
  assert.strictEqual(verdict.music, true);
  assert.ok(!app.local["s6:m"] && !app.local["fb:m"]);
  assert.strictEqual((await ask("m")).music, true);
});

test("a video opened from a link is scored by Scout and Sage with no request to YouTube", async () => {
  const opened = { id: "n", title: "How bridges are built", channel: "Bridges" };
  const tags = [{ name: "gemma4:e4b-it-qat" }];
  const run = async (where) => {
    const app = start({ local: { "lib:n": { ...opened, where } }, sync: { reviewOn: true }, kind: "learn:mid", tags });
    const { verdict } = await app.listener({ type: "watchVerdict", id: "n", score: true }, { tab: { id: 1 } });
    assert.ok(verdict && !verdict.quick && Number.isFinite(verdict.score));
    await until(() => app.local["s6:n"].refined);
    return app.toYouTube;
  };
  assert.deepStrictEqual(await run({ direct: 1 }), []);
  assert.ok((await run({ direct: 1, home: 1 })).length); // seen in a list too: as always
});

test("the review model re-checks the best scores first once the fast one is idle", async () => {
  const local = {
    "s6:low": { score: 5, kind: "light", pv: 3, art: 1, model: "gemma4:e2b-it-qat", t: 1 },
    "s6:junk": { score: 4, kind: "light", pv: 3, art: 1, model: "gemma4:e2b-it-qat", t: 1 },
    "s6:song": { score: 5, kind: "music", music: true, pv: 3, model: "gemma4:e2b-it-qat", t: 1 },
    "lib:junk": { id: "junk", title: "Junk" },
    "lib:song": { id: "song", title: "Song" },
    "s6:top": { score: 8, kind: "learn", quality: "high", pv: 3, model: "gemma4:e2b-it-qat", t: 1 },
    "s6:mid": { score: 7, kind: "learn", pv: 3, model: "gemma4:e2b-it-qat", deep: true, t: 1 },
    "lib:low": { id: "low", title: "Low" },
    "lib:top": { id: "top", title: "Top" },
    "lib:mid": { id: "mid", title: "Mid" },
  };
  const app = start({ local, kind: "learn:high", tags: [{ name: "gemma4:e4b-it-qat" }] });
  await until(() => ["top", "mid", "low"].every((id) => app.local[`s6:${id}`].refined));
  assert.strictEqual(app.local["s6:top"].refined, "gemma4:e4b-it-qat");
  assert.strictEqual(app.local["s6:top"].kind, "learn");
  assert.strictEqual(app.local["s6:top"].fast, "learn");
  // A second look with the page counts once.
  const order = app.reviewOrder.filter((id, i, all) => id !== all[i - 1]).slice(0, 3);
  assert.strictEqual(order.join(), "top,mid,low");
  // A reviewed score stays put when looked up with the fast model.
  const { verdicts } = await app.send("lookup", { id: "top", title: "Top" });
  assert.strictEqual(verdicts.top.refined, "gemma4:e4b-it-qat");
  const st = await app.listener({ type: "reviewStatus" }, {});
  assert.strictEqual(st.done, 3);
  assert.strictEqual(st.left, 0); // below 5 and music are skipped
  assert.ok(!app.local["s6:junk"].refined && !app.local["s6:song"].refined);
  assert.strictEqual(st.installed, true);
});

test("videos scored before goals existed get one when the fast model is idle", async () => {
  const local = {
    "s6:old": { score: 7, kind: "learn", pv: 3, model: "gemma4:e2b-it-qat", t: 1 },
    "lib:old": { id: "old", title: "How Rome fell" },
    "s6:nolib": { score: 7, kind: "learn", pv: 3, model: "gemma4:e2b-it-qat", t: 1 },
  };
  const app = start({ local, kind: "junk:low" });
  await until(() => app.local["s6:old"].goals);
  assert.strictEqual(app.local["s6:old"].goals.join(), "history");
  assert.strictEqual(app.local["s6:old"].kind, "learn"); // only the goal is taken
  assert.strictEqual(app.local["s6:nolib"].goals, undefined);
});

test("your kind and the bigger model's score are never undone by the fast model", async () => {
  const app = start({ kind: "gaming:mid", slow: "card:gemma4:e2b-it-qat" });
  const v = { id: "k", title: "Dune Sequels Explained", channel: "Alt" };
  const pending = app.send("classify", v);
  await until(() => app.calls.includes("card:gemma4:e2b-it-qat"));
  await app.listener({ type: "adjust", video: v, action: "kind", kind: "learn" }, { tab: { id: 1 } });
  const { verdicts } = await pending; // the batch answered "gaming" meanwhile
  assert.strictEqual(verdicts.k.kind, "learn");
  assert.strictEqual(app.local["s6:k"].kind, "learn");
  assert.strictEqual(app.local["fb:k"].kind, "learn"); // and it teaches the prompt

  const refined = { score: 9, kind: "deep", refined: "gemma4:e4b-it-qat", model: "gemma4:e4b-it-qat", t: 1 };
  const app2 = start({ local: { "s6:r": refined, "s5:old": { score: 2, user: "hide", t: 1 } } });
  const again = await app2.send("classify", { id: "r", title: "R" });
  assert.strictEqual(again.verdicts.r.refined, "gemma4:e4b-it-qat");
  assert.ok(!app2.calls.some((c) => c.startsWith("card")));
  await until(() => app2.local["s6:old"]); // a new prompt version keeps your marks
  assert.strictEqual(app2.local["s6:old"].user, "hide");
});

test("your marks survive every path: re-score, model switch, restarts, checks and reviews", async () => {
  const local = { "lib:k": { id: "k", title: "Dune: The Darkest Possible Future", channel: "Quinn's Ideas" } };
  const sync = {};
  const app = start({ local, sync, kind: "deep:mid", tags: [{ name: "gemma4:e4b-it-qat" }] });
  const v = { id: "k", title: "Dune: The Darkest Possible Future", channel: "Quinn's Ideas" };
  const h = { id: "h", title: "Hidden one", channel: "X" };
  await app.send("lookup", v, h);
  await app.send("classify", v, h);
  await app.listener({ type: "adjust", video: v, action: "kind", kind: "light" }, { tab: { id: 1 } });
  await app.listener({ type: "adjust", video: h, action: "hide" }, { tab: { id: 1 } });
  const isMine = () => app.local["s6:k"].user === "kind" && app.local["s6:k"].kind === "light" && app.local["s6:h"].user === "hide";

  await app.listener({ type: "clearCache" }, {}); // "Re-score"
  assert.ok(isMine(), "Re-score kept your marks");
  const again = await app.send("classify", v, h);
  assert.strictEqual(again.verdicts.k.kind, "light");
  await sleep(300); // full checks, reviews and the goals backfill run meanwhile
  assert.ok(isMine(), "checks and reviews kept your marks");
  sync.model = "gemma3:4b";
  const switched = await app.send("lookup", v);
  assert.strictEqual(switched.verdicts.k.kind, "light");

  // Lost from the scores (as an older Re-score did): put back from the records.
  delete app.local["s6:k"];
  delete app.local["s6:h"];
  const restarted = start({ local: app.local, sync, kind: "deep:mid" });
  await until(() => restarted.local["s6:k"] && restarted.local["s6:h"]);
  assert.strictEqual(restarted.local["s6:k"].kind, "light");
  assert.strictEqual(restarted.local["s6:k"].user, "kind");
  assert.strictEqual(restarted.local["s6:h"].user, "hide");
  const after = await restarted.send("lookup", v);
  assert.strictEqual(after.verdicts.k.kind, "light");
});

test("a backup brings back scores, marks, library and watch history", async () => {
  const app = start({ kind: "learn:mid" });
  const v = { id: "k", title: "Dune", channel: "Q", duration: "13:24", meta: "1M views, 3y ago" };
  await app.send("lookup", v);
  await app.send("classify", v);
  await app.listener({ type: "adjust", video: v, action: "kind", kind: "light" }, {});
  await app.listener({ type: "watch", report: { id: "k", opened: true, pos: 800, duration: 804, played: 800 } }, {});
  await app.listener({ type: "library" }, {}); // waits for writes
  const data = Object.fromEntries(Object.entries(app.local).filter(([k]) => /^(s6|lib|watch|fb):/.test(k)));
  const file = JSON.parse(JSON.stringify({ app: "better-youtube", data }));

  const fresh = start({ kind: "deep:high" }); // after a reinstall
  await fresh.send("lookup", v);
  await fresh.send("classify", v); // scored again meanwhile
  const res = await fresh.listener({ type: "importBackup", file }, {});
  assert.ok(res.ok);
  assert.strictEqual(res.counts.scores.restored, 1); // your mark beats the fresh score
  assert.strictEqual(res.counts.videos.alreadyHere, 1);
  const twice = await fresh.listener({ type: "importBackup", file }, {});
  assert.strictEqual(twice.counts.scores.restored, 0);
  assert.strictEqual(twice.counts.scores.alreadyHere, 1);
  assert.strictEqual(fresh.local["lib:k"].seenCount, 1); // restoring twice doesn't inflate it
  assert.strictEqual(fresh.local["s6:k"].kind, "light");
  assert.strictEqual(fresh.local["s6:k"].user, "kind");
  assert.strictEqual(fresh.local["watch:k"].done, true);
  assert.strictEqual(fresh.local["lib:k"].views, 1000000);
  assert.strictEqual((await fresh.listener({ type: "importBackup", file: { nope: 1 } }, {})).ok, false);
});

test("Sage looks again at its verdicts from before the new categories once, not at its newer ones", async () => {
  const local = {
    "s6:old": { score: 10, kind: "deep", quality: "high", refined: "gemma4:12b", model: "gemma4:12b", pv: 2, t: 1 },
    "s6:new": { score: 8, kind: "think", quality: "high", refined: "gemma4:e4b-it-qat", pv: 3, model: "gemma4:e4b-it-qat", t: 1 },
    "s6:mine": { score: 10, kind: "deep", user: "kind", refined: undefined, t: 1 },
    "lib:old": { id: "old", title: "Old" },
    "lib:new": { id: "new", title: "New" },
    "lib:mine": { id: "mine", title: "Mine" },
  };
  const app = start({ local, kind: "light:high", tags: [{ name: "gemma4:e4b-it-qat" }] });
  await until(() => app.local["s6:old"].pv === 3);
  assert.strictEqual(app.local["s6:old"].kind, "light");
  await sleep(100);
  assert.strictEqual([...new Set(app.reviewOrder)].join(), "old");
  assert.strictEqual(app.local["s6:new"].score, 8);
  assert.strictEqual(app.local["s6:mine"].kind, "deep"); // storage is never rewritten; it reads as think or learn
});

const FULL = "model requires more system memory (5.6 GiB) than is available (3.1 GiB)";

test("the panel says why Scout can't answer, and stops saying it once it can", async () => {
  const refuse = { "gemma4:e2b-it-qat": FULL };
  const app = start({ refuse, tags: [{ name: "gemma4:e2b-it-qat" }] });
  assert.strictEqual((await app.listener({ type: "status" }, {})).ok, true);
  assert.match((await app.send("classify", video("a"))).error, /more system memory/);
  assert.strictEqual((await app.listener({ type: "status" }, {})).problem, "memory");
  refuse["gemma4:e2b-it-qat"] = "unexpected end of file";
  await app.send("classify", video("b"));
  const failing = await app.listener({ type: "status" }, {});
  assert.strictEqual(failing.problem, "failing");
  assert.match(failing.detail, /unexpected end of file/);
  // Not downloaded yet isn't a fault to explain here: that has its own step.
  refuse["gemma4:e2b-it-qat"] = "model 'gemma4:e2b-it-qat' not found";
  await app.send("classify", video("c"));
  assert.strictEqual((await app.listener({ type: "status" }, {})).ok, true);
  delete refuse["gemma4:e2b-it-qat"];
  await app.send("classify", video("d"));
  assert.strictEqual((await app.listener({ type: "status" }, {})).problem, null);
});

test("when only Sage doesn't fit in memory, it rests instead of trying again and again", async () => {
  const local = Object.fromEntries(
    ["x", "y", "z"].flatMap((id) => [
      [`s6:${id}`, { score: 8, kind: "learn", quality: "high", pv: 3, model: "gemma4:e2b-it-qat", deep: true, t: 1 }],
      [`lib:${id}`, { id, title: id }],
    ])
  );
  const app = start({ local, kind: "learn:mid", refuse: { "gemma4:e4b-it-qat": FULL }, tags: [{ name: "gemma4:e2b-it-qat" }, { name: "gemma4:e4b-it-qat" }] });
  const tries = () => app.calls.filter((c) => c === "refused:gemma4:e4b-it-qat").length;
  await until(() => tries() > 0);
  await sleep(150);
  assert.strictEqual(tries(), 1);
  assert.strictEqual((await app.listener({ type: "reviewStatus" }, {})).noRoom, true);
  // Scout isn't affected.
  assert.strictEqual((await app.send("classify", video("a"))).verdicts.a.score, 7);
  assert.strictEqual((await app.listener({ type: "status" }, {})).ok, true);
});

test("models answer in short lines; one that can't is asked in JSON, and keeps JSON after two misses", async () => {
  const fast = start({ kind: "learn:mid" });
  const { verdicts } = await fast.send("classify", video("a"), video("b"));
  assert.strictEqual(verdicts.a.score, 7);
  assert.strictEqual(JSON.stringify(verdicts.b.goals), '["history"]');
  assert.strictEqual(fast.formats.join(), "lines");

  const app = start({ kind: "learn:mid", noLines: true });
  assert.strictEqual((await app.send("classify", video("c"))).verdicts.c.score, 7);
  assert.strictEqual(app.formats.join(), "lines,json");
  await app.send("classify", video("d"));
  await app.send("classify", video("e"));
  assert.strictEqual(app.formats.slice(0, 5).join(), "lines,json,lines,json,json");
});

test("with Ollama closed, videos are remembered and scored once it's back", async () => {
  const down = { now: true };
  const app = start({ down, kind: "learn:mid" });
  const first = await app.send("classify", video("a"), video("b"));
  assert.match(first.error, /can't reach Ollama/);
  await until(() => (app.local.missed || []).length === 2);
  assert.strictEqual((await app.listener({ type: "aiUp" }, {})).up, false);
  down.now = false;
  assert.strictEqual((await app.listener({ type: "aiUp" }, {})).up, true);
  await until(() => app.local["s6:a"] && app.local["s6:b"]);
  assert.strictEqual(app.local["s6:a"].score, 7);
  await until(() => (app.local.missed || []).length === 0);
});

test("errors from Sprout's pages and a failed restore land in the log", async () => {
  const app = start();
  await app.listener({ type: "pageError", where: "welcome.html", kind: "error", message: "boom" }, {});
  await app.listener({ type: "importBackup", file: { app: "something else" } }, {});
  await sleep(1200); // the log is saved a second after the last entry
  await until(() => (app.local.log || []).length >= 2);
  const types = app.local.log.map((e) => e.type);
  assert.ok(types.includes("bug") && types.includes("backup-restore-refused"), types.join());
});

test("undo puts the mark's record back too, and a running check is never saved", async () => {
  const app = start({ kind: "learn:mid" });
  const a = video("u1");
  await app.send("classify", a);
  const adjust = (m) => app.listener({ type: "adjust", video: a, ...m }, { tab: { id: 1 } });
  const up = (await adjust({ action: "nudge", delta: 1 })).verdict;
  await adjust({ action: "hide" });
  assert.strictEqual(app.local["fb:u1"].action, "hide");
  await adjust({ action: "restore", previous: { ...up, checking: true } });
  assert.strictEqual(app.local["fb:u1"].action, "up");
  assert.strictEqual(app.local["s6:u1"].user, "up");
  assert.strictEqual(app.local["s6:u1"].checking, undefined);
});

test("videos are remembered with the page the content script says it's on", async () => {
  const app = start();
  await app.listener({ type: "lookup", videos: [video("w1")], where: "subs" }, { url: "https://www.youtube.com/", tab: { id: 1 } });
  await until(() => app.local["lib:w1"]);
  assert.ok(JSON.stringify(app.local["lib:w1"]).includes("subs"));
});

test("past the day's limit of video pages, full checks run without opening the page", async () => {
  const day = new Date().toISOString().slice(0, 10);
  const app = start({ local: { pageFetches: { day, n: 150 } }, deepKind: "junk:low" });
  await app.send("classify", video("p1"));
  await until(() => app.local["s6:p1"] && app.local["s6:p1"].deep);
  assert.ok(!app.calls.includes("page"), app.calls.join());
});

test("a closer look can't call a video junk without having read its page", async () => {
  const day = new Date().toISOString().slice(0, 10);
  const pageFetches = { day, n: 150 };
  const scout = start({ local: { pageFetches: { ...pageFetches } }, kind: "make:mid", deepKind: "junk:low" });
  await scout.send("classify", video("p1"));
  await until(() => scout.local["s6:p1"] && scout.local["s6:p1"].deep);
  const kept = scout.local["s6:p1"];
  assert.deepStrictEqual([kept.kind, kept.quality, kept.score, kept.full, kept.page], ["make", "mid", 7, "junk", false]);
  assert.ok(kept.themes.length);
  const looks = () => scout.calls.filter((c) => c === "model").length;
  const before = looks();
  await scout.send("classify", video("p1"));
  await sleep(60);
  assert.strictEqual(looks(), before, "it isn't checked over and over");

  // The same for Sage, also on one that Scout's closer look had wrongly made junk.
  const wrong = { score: 0, kind: "junk", quality: "low", deep: true, page: false, full: "junk", fast: "learn", pv: 3, model: "gemma4:e2b-it-qat", t: 1 };
  const local = { pageFetches: { ...pageFetches }, "s6:s": { ...wrong }, "lib:s": { id: "s", title: "S" }, "s6:mine": { ...wrong, user: "junk" }, "lib:mine": { id: "mine", title: "Mine" } };
  const sage = start({ local, deepKind: "junk:low", tags: [{ name: "gemma4:e4b-it-qat" }] });
  assert.strictEqual((await sage.send("lookup", video("s"))).verdicts.s.score, 7);
  await until(() => sage.local["s6:s"].refined);
  assert.deepStrictEqual([sage.local["s6:s"].kind, sage.local["s6:s"].score, sage.local["s6:s"].fast], ["learn", 7, "learn"]);
  assert.strictEqual(sage.local["s6:mine"].kind, "junk"); // your own mark stays

  // With the page read, junk wins; and a first look's junk stays junk.
  const read = start({ kind: "make:mid", deepKind: "junk:low" });
  await read.send("classify", video("r"));
  await until(() => read.local["s6:r"] && read.local["s6:r"].deep);
  assert.deepStrictEqual([read.local["s6:r"].kind, read.local["s6:r"].page], ["junk", true]);
  const junk = start({ local: { pageFetches: { ...pageFetches } }, kind: "junk:mid", deepKind: "junk:low" });
  await junk.send("classify", video("j"));
  await until(() => junk.local["s6:j"] && junk.local["s6:j"].deep);
  assert.strictEqual(junk.local["s6:j"].kind, "junk");
});

test("Sage has the last word on what Scout calls junk at first sight, once, for videos you're shown", async () => {
  const SAGE = "gemma4:e4b-it-qat";
  const tags = [{ name: SAGE }];
  const cards = (app) => app.calls.filter((c) => c === `card:${SAGE}`).length;
  const day = new Date().toISOString().slice(0, 10);
  const junk = { score: 0, kind: "junk", quality: "low", pv: 3, model: "gemma4:e2b-it-qat", t: 1 };
  const local = {
    pageFetches: { day, n: 150 },
    "s6:mine": { ...junk, user: "junk" },
    "s6:rule": { ...junk, rule: "under a minute" },
    "s6:read": { ...junk, deep: true, page: true, fast: "learn" },
    "s6:unseen": { ...junk },
    "lib:unseen": { id: "unseen", title: "Unseen" },
    "block:channel b": { channel: "Channel b" },
  };
  const app = start({ local, tags, kind: "junk:low", deepKind: "junk:low", cardKind: { [SAGE]: "learn:high" } });
  const first = await app.send("classify", video("a"));
  assert.strictEqual(first.verdicts.a.score, 0);
  await app.send("lookup", video("a"), video("b"), video("mine"), video("rule"), video("read"));
  // Freed. The full look comes later and says junk, but it read no page.
  await until(() => app.local["s6:a"].deep);
  const a = app.local["s6:a"];
  assert.deepStrictEqual([a.kind, a.score, a.refined, a.fast, a.full], ["learn", 8, SAGE, "junk", "junk"]);
  await app.send("lookup", video("a"));
  await sleep(80);
  assert.strictEqual(cards(app), 1);
  for (const id of ["mine", "rule", "read", "unseen"]) assert.ok(!app.local[`s6:${id}`].second && app.local[`s6:${id}`].kind === "junk", id);
  assert.strictEqual(app.local["s6:b"].user, "hide");

  // With its page read, the full look may still hide it.
  const read = start({ tags, kind: "junk:low", deepKind: "junk:low", cardKind: { [SAGE]: "learn:mid" } });
  await read.send("classify", video("r"));
  await read.send("lookup", video("r"));
  await until(() => read.local["s6:r"].deep);
  assert.deepStrictEqual([read.local["s6:r"].kind, read.local["s6:r"].page], ["junk", true]);

  // Sage agrees: it stays junk, and that was the only look.
  const both = start({ tags, kind: "junk:low" });
  await both.send("classify", video("j"));
  await both.send("lookup", video("j"));
  await until(() => both.local["s6:j"].second);
  await both.send("lookup", video("j"));
  await sleep(80);
  assert.deepStrictEqual([both.local["s6:j"].kind, both.local["s6:j"].score, cards(both)], ["junk", 0, 1]);
  assert.ok(!both.calls.includes("model"));

  // Without Sage nothing changes.
  const alone = start({ kind: "junk:low", tags: [{ name: "gemma4:e2b-it-qat" }] });
  await alone.send("classify", video("n"));
  await sleep(80);
  assert.ok(!alone.local["s6:n"].second && alone.local["s6:n"].kind === "junk");
});

test("old scores are sorted into the new categories by Scout when idle, best first; marks and Sage's stay", async () => {
  const local = {
    "s6:d": { score: 9, kind: "deep", quality: "high", model: "gemma4:e2b-it-qat", t: 1 },
    "s6:g": { score: 4, kind: "gaming", model: "gemma4:e2b-it-qat", t: 1 },
    "s6:f": { score: 4, kind: "light", model: "gemma4:e2b-it-qat", t: 1 },
    "s6:u": { score: 9, kind: "deep", user: "kind", t: 1 },
    "lib:d": { id: "d", title: "D" },
    "lib:g": { id: "g", title: "G" },
    "lib:f": { id: "f", title: "F" },
    "lib:u": { id: "u", title: "U" },
  };
  const app = start({ local, kind: "make:mid" });
  await until(() => app.local["s6:d"].pv === 3 && app.local["s6:g"].pv === 3);
  assert.strictEqual(app.local["s6:d"].kind, "make");
  assert.strictEqual(app.local["s6:d"].score, 7);
  assert.strictEqual(app.local["s6:f"].pv, undefined); // old fun waits until it's seen again
  assert.strictEqual(app.local["s6:u"].kind, "deep");
  await app.send("lookup", video("f"));
  await until(() => app.local["s6:f"].pv === 3);
});

test("Scout votes again on what Sage rates high under the new rules; your marks aren't asked", async () => {
  const sage = { kind: "deep", quality: "high", refined: "gemma4:e4b-it-qat", model: "gemma4:e4b-it-qat", fast: "deep", fastScore: 10, goals: ["science"], t: 1 };
  const local = {
    "s6:both": { ...sage, kind: "learn", pv: 3, fastPv: undefined },
    "s6:mine": { ...sage, kind: "learn", pv: 3, user: "up", score: 9 },
    "lib:both": { id: "both", title: "Both" },
    "lib:mine": { id: "mine", title: "Mine" },
  };
  const app = start({ local, kind: "learn:high" });
  await until(() => app.local["s6:both"].fastPv === 3);
  assert.strictEqual(app.local["s6:both"].fastQuality, "high");
  assert.strictEqual(app.local["s6:both"].score, 9);
  assert.strictEqual(app.local["s6:both"].kind, "learn"); // Sage's own answer stays
  assert.strictEqual(app.local["s6:mine"].fastPv, undefined);

  const mid = start({ local: { "s6:x": { ...sage, kind: "learn", pv: 3, score: 8 }, "lib:x": { id: "x", title: "X" } }, kind: "learn:mid" });
  await until(() => mid.local["s6:x"].fastPv === 3);
  assert.strictEqual(mid.local["s6:x"].score, 8);
});

test("a full check opens the video's page only when its first look could change the result", async () => {
  const same = start({ kind: "light:mid" });
  await same.send("classify", video("s"));
  await until(() => same.local["s6:s"] && same.local["s6:s"].deep);
  assert.ok(!same.calls.includes("page"), same.calls.join());
  assert.ok(!same.calls.includes("transcript"));
  const flips = start({ kind: "light:mid", deepKind: "junk:low" });
  await flips.send("classify", video("f"));
  await until(() => flips.local["s6:f"] && flips.local["s6:f"].deep);
  assert.ok(flips.calls.includes("page"));
  assert.strictEqual(flips.local["s6:f"].page, true);
});

test("after a fresh start the good backup file is left alone, even after the background restarts", async () => {
  const local = {};
  start({ local }); // storage was wiped: nothing in the library
  await until(() => "backupMainOk" in local);
  assert.strictEqual(local.backupMainOk, false);
  local["lib:n1"] = { id: "n1", title: "New" }; // a few new videos meanwhile
  const saved = [];
  const again = start({ local, saved }); // Firefox wakes the background again
  await sleep(50);
  assert.strictEqual(local.backupMainOk, false); // still waiting for a restore
  const res = await again.listener({ type: "backup" }, {}); // "Back up now": in files of its own at first
  assert.ok(res.ok && res.newStart, JSON.stringify(res));
  assert.ok(!saved.includes("better-youtube/backup.json"), saved.join());
  assert.strictEqual(local.backupMainOk, false);
  const sure = await again.listener({ type: "backup", sure: true }, {}); // clicked once more
  assert.ok(sure.ok && !sure.newStart, JSON.stringify(sure));
  assert.ok(saved.includes("better-youtube/backup.json"), saved.join());
  assert.strictEqual(local.backupMainOk, true);
});

test("restoring a new library's small backup doesn't let it replace the good main file", async () => {
  const small = { app: "better-youtube", newStart: true, data: { "lib:n1": { id: "n1", title: "New" } } };
  const local = {};
  const saved = [];
  const app = start({ local, saved });
  await until(() => "backupMainOk" in local);
  const res = await app.listener({ type: "importBackup", file: small }, {});
  assert.ok(res.ok && res.newStart, JSON.stringify(res));
  await app.listener({ type: "backup" }, {});
  assert.ok(!saved.includes("better-youtube/backup.json"), saved.join());
  // The big one after it: from then on the main file is kept up to date again.
  const big = await app.listener({ type: "importBackup", file: { app: "better-youtube", data: { "lib:a": { id: "a", title: "A" } } } }, {});
  assert.ok(big.ok && !big.newStart);
  assert.ok(local["lib:n1"] && local["lib:a"]);
  const both = await app.listener({ type: "backup" }, {});
  assert.ok(both.files.includes("better-youtube/backup.json") && !both.newStart);
  // And where the main file is this library's already, a small one changes nothing.
  assert.ok(!(await app.listener({ type: "importBackup", file: small }, {})).newStart);
  assert.strictEqual(local.backupMainOk, true);
});

const DAY_FILE = () => `better-youtube/backups/backup-${new Date().toLocaleDateString("en", { weekday: "long" }).toLowerCase()}.json`;
const MONTH_FILE = () => `better-youtube/backups/backup-${new Date().toLocaleDateString("en", { month: "long" }).toLowerCase()}.json`;
const MAIN_FILE = "better-youtube/backup.json";
const withLibrary = () => ({ "lib:a": { id: "a", title: "A" }, backupMainOk: true });

test("two backups at the same moment leave both files", async () => {
  const disk = {};
  const app = start({ local: withLibrary(), saved: firefoxDownloads(disk) });
  const all = await Promise.all([1, 2, 3].map(() => app.listener({ type: "backup" }, {})));
  assert.ok(all.every((r) => r.ok), JSON.stringify(all));
  assert.deepStrictEqual(Object.keys(disk).sort(), [MAIN_FILE, DAY_FILE()].sort());
});

test("a backup that fails leaves the main file alone and says so", async () => {
  const disk = { [MAIN_FILE]: 123 };
  const local = withLibrary();
  const app = start({ local, saved: firefoxDownloads(disk, { fails: () => true }) });
  const res = await app.listener({ type: "backup" }, {});
  assert.strictEqual(res.ok, false);
  assert.strictEqual(disk[MAIN_FILE], 123);
  assert.ok(!local.lastBackup);
  assert.strictEqual(local.backupUnfinished.failed, true);
  assert.strictEqual((await app.listener({ type: "install" }, {})).backupFailed, true);
});

test("a main file that fails once is written again; twice, and the dated copy is there", async () => {
  const once = {};
  let app = start({ local: withLibrary(), saved: firefoxDownloads(once, { fails: (f, nth) => f === MAIN_FILE && nth === 1 }) });
  assert.ok((await app.listener({ type: "backup" }, {})).ok);
  assert.deepStrictEqual(Object.keys(once).sort(), [MAIN_FILE, DAY_FILE()].sort());
  const twice = {};
  const local = withLibrary();
  app = start({ local, saved: firefoxDownloads(twice, { fails: (f) => f === MAIN_FILE }) });
  const res = await app.listener({ type: "backup" }, {});
  assert.strictEqual(res.ok, false);
  assert.deepStrictEqual([...res.saved], [DAY_FILE()]);
  assert.deepStrictEqual(Object.keys(twice), [DAY_FILE()]);
});

test("after a main file that failed, the good dated copy waits until the main file is there", async () => {
  const disk = {};
  const local = withLibrary();
  let app = start({ local, saved: firefoxDownloads(disk, { fails: (f) => f === MAIN_FILE }) });
  await app.listener({ type: "backup" }, {});
  assert.strictEqual(local.backupUnfinished.file, MAIN_FILE);
  // Still no room, for any file: the dated copy is left alone.
  app = start({ local, saved: firefoxDownloads(disk, { fails: () => true }) });
  assert.strictEqual((await app.listener({ type: "backup" }, {})).ok, false);
  assert.deepStrictEqual(Object.keys(disk), [DAY_FILE()]);
  // Room again: both, and the next one starts with the dated copy as usual.
  app = start({ local, saved: firefoxDownloads(disk) });
  assert.deepStrictEqual([...(await app.listener({ type: "backup" }, {})).files], [MAIN_FILE, DAY_FILE()]);
  assert.deepStrictEqual([...(await app.listener({ type: "backup" }, {})).files], [DAY_FILE(), MAIN_FILE]);
  assert.ok(!local.backupUnfinished);
});

test("the month's copy is made once, and never when it isn't known if there is one", async () => {
  const local = withLibrary();
  const saved = [];
  const app = start({ local, saved });
  const backup = async () => (saved.length = 0, await app.listener({ type: "backup" }, {}), [...saved]);
  assert.deepStrictEqual(await backup(), [DAY_FILE(), MAIN_FILE]); // new here, or just reinstalled
  local.monthCopy = "2020-1"; // the last one was made in another month
  assert.deepStrictEqual(await backup(), [DAY_FILE(), MAIN_FILE, MONTH_FILE()]);
  assert.deepStrictEqual(await backup(), [DAY_FILE(), MAIN_FILE]);
  // Cut off at the month's copy: that one first, the others are good.
  local.monthCopy = "2020-1";
  local.backupUnfinished = { at: 1, file: MONTH_FILE() };
  assert.deepStrictEqual(await backup(), [MONTH_FILE(), DAY_FILE(), MAIN_FILE]);
  // A library that lost most of its videos gets files of its own.
  Object.assign(local, { monthCopy: "2020-1", lastBackupVideos: 900 });
  const day = DAY_FILE().replace("backup-", "backup-new-start-");
  const since = (d) => `better-youtube/backup-new-start-${d}.json`;
  assert.deepStrictEqual(await backup(), [day, since(new Date().toISOString().slice(0, 10))]);
  assert.strictEqual(local.monthCopy, "2020-1");
  // One file for as long as it's that library; the next one gets another.
  local.newStart = "2020-01-05";
  assert.deepStrictEqual(await backup(), [day, since("2020-01-05")]);
  local.lastBackupVideos = 0;
  await backup();
  assert.strictEqual(local.newStart, null);
});

// A library with a video of each sort, last seen some days ago.
const DAYS_AGO = (n) => Date.now() - n * 86400000 - 60000;
function agedLibrary() {
  const local = { backupMainOk: true };
  const put = (id, days, verdict, more = {}) => {
    local[`lib:${id}`] = { id, title: `Title ${id}`, channel: `Channel ${id}`, firstSeen: DAYS_AGO(days), lastSeen: DAYS_AGO(days) };
    if (verdict) local[`s6:${id}`] = { model: "gemma4:e2b-it-qat", pv: 3, t: 1, art: 2, goals: ["other"], themes: [], ...verdict };
    Object.assign(local, more);
  };
  for (const d of [1, 2, 3]) put(`new${d}`, d, { kind: "junk", quality: "low", score: 1 });
  put("junk", 31, { kind: "junk", quality: "low", score: 1 }, { "go:junk": ["x"], "mk:junk": { kind: "jazz" } });
  put("junk29", 29, { kind: "junk", quality: "low", score: 1 });
  put("news", 31, { kind: "news", quality: "mid", score: 4 });
  put("fun89", 89, { kind: "light", quality: "mid", score: 4 });
  put("fun", 91, { kind: "light", quality: "mid", score: 4 });
  put("song", 91, { kind: "music", music: true, score: 5 });
  put("lofi", 91, null); // music by its title: never has a saved score
  local["lib:lofi"].title = "lofi hip hop mix - beats to relax/study to";
  put("weak", 400, { kind: "learn", quality: "low", score: 4 });
  put("unscored", 400, null);
  put("good", 400, { kind: "learn", quality: "high", score: 8 });
  put("opened", 400, { kind: "junk", quality: "low", score: 1 }, { "watch:opened": { id: "opened", opens: 1 } });
  put("marked", 400, { kind: "junk", quality: "low", score: 1, user: "down" });
  put("oldmark", 400, { kind: "junk", quality: "low", score: 1 }, { "fb:oldmark": { id: "oldmark", vote: "junk" } });
  put("shared", 400, { kind: "light", quality: "low", score: 3 }, { shareSent: { shared: "abc" } });
  return local;
}
const libraryOf = (local) => Object.keys(local).filter((k) => k.startsWith("lib:")).map((k) => k.slice(4)).sort();

test("old videos are forgotten after a backup that has them, and their scores stay", async () => {
  const local = agedLibrary();
  const before = structuredClone(local);
  const saved = [];
  const app = start({ local, saved });
  const res = await app.listener({ type: "backup" }, {});
  assert.strictEqual(res.videos, libraryOf(before).length); // the file still has them all
  await until(() => local.forgotten);
  const gone = libraryOf(before).filter((id) => !libraryOf(local).includes(id));
  assert.deepStrictEqual(gone, ["fun", "junk", "lofi", "news", "song"]);
  for (const id of gone) assert.deepStrictEqual(local[`s6:${id}`], before[`s6:${id}`]);
  assert.ok(!("go:junk" in local) && !("mk:junk" in local));
  assert.strictEqual(local.forgotten.videos, 5);
  assert.strictEqual(local.lastBackupVideos, libraryOf(local).length);
  const again = await app.listener({ type: "backup" }, {});
  assert.deepStrictEqual([...again.files], [DAY_FILE(), MAIN_FILE]); // not taken for a library that lost its data
  // Nothing more to forget the second time.
  await sleep(20);
  assert.strictEqual(local.forgotten.videos, 5);
  assert.strictEqual((await app.listener({ type: "install" }, {})).forgotten, 5);
});

test("a channel with songs and junk doesn't become a music channel when its junk is old", async () => {
  const local = agedLibrary();
  const put = (id, channel, verdict) => {
    local[`lib:${id}`] = { id, title: `Title ${id}`, channel, firstSeen: DAYS_AGO(40), lastSeen: DAYS_AGO(40) };
    local[`s6:${id}`] = { model: "gemma4:e2b-it-qat", pv: 3, t: 1, art: 2, goals: ["other"], themes: [], ...verdict };
  };
  const junk = { kind: "junk", quality: "low", score: 1 };
  const song = { kind: "music", music: true, score: 5 };
  for (const i of [1, 2]) put(`song${i}`, "Mixed", song);
  for (const i of [1, 2, 3]) put(`mixed${i}`, "Mixed", junk);
  put("one", "One song", song);
  put("alone", "One song", junk);
  await start({ local, saved: [] }).listener({ type: "backup" }, {});
  await until(() => local.forgotten);
  const left = libraryOf(local);
  assert.ok(["mixed1", "mixed2", "mixed3", "song1", "song2", "one"].every((id) => left.includes(id)));
  assert.ok(!left.includes("alone") && !left.includes("junk")); // one song isn't a music channel yet
});

test("most of the library may go at once, and the main backup file is still kept up to date", async () => {
  const local = { backupMainOk: true };
  for (const d of [1, 2, 3]) local[`lib:n${d}`] = { id: `n${d}`, title: "New", lastSeen: DAYS_AGO(d) };
  for (let i = 0; i < 1200; i++) {
    local[`lib:j${i}`] = { id: `j${i}`, title: "Old", lastSeen: DAYS_AGO(40) };
    local[`s6:j${i}`] = { kind: "junk", quality: "low", score: 1, model: "gemma4:e2b-it-qat", pv: 3, t: 1 };
  }
  const saved = [];
  const app = start({ local, saved });
  await app.listener({ type: "backup" }, {});
  await until(() => libraryOf(local).length === 3 && local.forgotten.videos === 1200);
  assert.strictEqual(local.lastBackupVideos, 3);
  assert.deepStrictEqual([...(await app.listener({ type: "backup" }, {})).files], [DAY_FILE(), MAIN_FILE]);
});

test("nothing is forgotten when the backup fails, or when the clock jumped ahead", async () => {
  const failed = agedLibrary();
  const many = libraryOf(failed).length;
  await start({ local: failed, saved: firefoxDownloads({}, { fails: () => true }) }).listener({ type: "backup" }, {});
  await sleep(50);
  assert.strictEqual(libraryOf(failed).length, many);
  const jumped = agedLibrary();
  for (const k of Object.keys(jumped)) if (k.startsWith("lib:")) jumped[k].lastSeen -= 365 * 86400000;
  jumped["lib:new1"].lastSeen = Date.now(); // the first video seen on the wrong day
  assert.ok((await start({ local: jumped, saved: [] }).listener({ type: "backup" }, {})).ok);
  await sleep(50);
  assert.strictEqual(libraryOf(jumped).length, many);
});

test("a video marked, opened or seen just as it's being forgotten stays", async () => {
  const v = { id: "junk", title: "Title junk", channel: "Channel junk" };
  const ways = {
    mark: { type: "adjust", video: v, action: "nudge", delta: 1 },
    open: { type: "watch", report: { id: "junk", opened: true, played: 5, title: v.title } },
    seen: { type: "lookup", videos: [v], where: "home" },
  };
  for (const [what, message] of Object.entries(ways)) {
    const local = agedLibrary();
    const app = start({ local, saved: [] });
    await Promise.all([app.listener({ type: "backup" }, {}), app.listener(message, { tab: { id: 1 } })]);
    await until(() => local.forgotten);
    assert.ok(local["lib:junk"], what);
    assert.ok(!local["lib:news"], what);
  }
  // Marked after the last look at it, in the very moment it goes.
  const aged = agedLibrary();
  const local = new Proxy(aged, {
    deleteProperty(o, k) {
      if (k === "lib:junk") o["fb:junk"] = { id: "junk", vote: "good" };
      return delete o[k];
    },
  });
  await start({ local, saved: [] }).listener({ type: "backup" }, {});
  await until(() => aged.forgotten);
  assert.strictEqual(aged["lib:junk"].title, "Title junk");
  assert.strictEqual(aged.forgotten.videos, 4);
});

const SCOUT = "gemma4:e2b-it-qat";
const song = (more = {}) => ({ score: 5, kind: "music", music: true, model: SCOUT, pv: 3, t: 1, ...more });

test("Scout names the music the rules can't, once, without touching the score", async () => {
  const local = {
    "s6:a": song(), "lib:a": { id: "a", title: "Night walk", channel: "Someone" },
    "s6:b": song(), "lib:b": { id: "b", title: "Unknown thing", channel: "Nobody" },
    "s6:c": song(), "lib:c": { id: "c", title: "Late night jazz", channel: "Bar" }, // the rules know
    "s6:d": song({ user: "kind", musicKind: "rock" }), "lib:d": { id: "d", title: "Mine", channel: "Me" },
    "s6:e": song(), "lib:e": { id: "e", title: "Named before", channel: "Old" }, "mk:e": { kind: "live" },
  };
  const before = JSON.stringify(local["s6:a"]);
  const app = start({ local, sync: { myHome: true }, says: { "Night walk": "jazz" } });
  await until(() => app.local["mk:b"]);
  assert.strictEqual(app.local["mk:a"].kind, "jazz");
  assert.strictEqual(app.local["mk:b"].kind, "other");
  assert.ok(!app.local["mk:c"] && !app.local["mk:d"]);
  assert.strictEqual(app.local["mk:e"].kind, "live");
  assert.strictEqual(JSON.stringify(app.local["s6:a"]), before);
  const lib = await app.listener({ type: "library" }, {});
  assert.strictEqual(lib.items.find((i) => i.id === "a").musicKind, "jazz");
  // Woken again, it asks nothing more.
  const again = start({ local, sync: { myHome: true } });
  await sleep(100);
  assert.ok(!again.calls.includes("music-kinds"));
});

test("music isn't named while the Sprout page is off", async () => {
  const app = start({ local: { "s6:a": song(), "lib:a": { id: "a", title: "Night walk", channel: "Someone" } } });
  await sleep(100);
  assert.ok(!app.calls.includes("music-kinds"));
});

test("your own kind of music is kept, undone, and put back when the score is lost", async () => {
  const app = start({ kind: "music" });
  const v = { id: "a", title: "Night walk", channel: "Someone" };
  await app.send("classify", v);
  await until(() => app.local["s6:a"]);
  const previous = { ...app.local["s6:a"] };
  const adjust = (m) => app.listener({ type: "adjust", video: v, ...m }, {});
  assert.ok((await adjust({ action: "kind", kind: "music", musicKind: "polka" })).error);
  assert.ok((await adjust({ action: "kind", kind: "learn", musicKind: "jazz" })).error);
  const { verdict } = await adjust({ action: "kind", kind: "music", musicKind: "jazz" });
  assert.strictEqual(`${verdict.user} ${verdict.kind} ${verdict.musicKind} ${verdict.music}`, "kind music jazz true");
  // The score is lost: the mark comes back from its record.
  delete app.local["s6:a"];
  const again = start({ local: app.local });
  await until(() => again.local["s6:a"]);
  assert.strictEqual(again.local["s6:a"].musicKind, "jazz");
  assert.strictEqual(again.local["s6:a"].user, "kind");
  // Undo, and another category, both drop it.
  await adjust({ action: "restore", previous });
  assert.ok(!app.local["s6:a"].musicKind && !app.local["fb:a"]);
  await adjust({ action: "kind", kind: "music", musicKind: "jazz" });
  assert.ok(!(await adjust({ action: "kind", kind: "learn" })).verdict.musicKind);
});

test("old music is looked at again only where nothing says it's music, and is never hidden by it", async () => {
  const old = song({ pv: 2 });
  const local = () => ({
    "s6:a": { ...old }, "lib:a": { id: "a", title: "New phone, first impressions", channel: "Gadgets" },
    "s6:b": { ...old }, "lib:b": { id: "b", title: "Late night jazz", channel: "Bar" },
    "s6:c1": { ...old }, "lib:c1": { id: "c1", title: "Track one", channel: "Songs" },
    "s6:c2": { ...old }, "lib:c2": { id: "c2", title: "Track two", channel: "Songs" },
    "s6:d": { ...old, user: "kind" }, "lib:d": { id: "d", title: "Mine", channel: "Me" },
  });
  const app = start({ local: local(), kind: "news:mid" });
  await until(() => app.local["s6:a"].kind === "news");
  await sleep(50);
  for (const id of ["b", "c1", "c2", "d"]) assert.strictEqual(app.local[`s6:${id}`].pv, 2, id);
  const junk = start({ local: local(), kind: "junk:low" });
  await until(() => junk.local["s6:a"].pv === 3);
  assert.strictEqual(junk.local["s6:a"].kind, "music");
});

const MARK = { "fb:m": { id: "m", title: "Loud thing", vote: "junk", at: "2026-01-01" } };

test("junk needs two yeses: asked again without your marks, and the second answer counts", async () => {
  const freed = start({ local: { ...MARK }, marked: "junk:low", kind: "think:mid" });
  const { verdicts } = await freed.send("classify", video("a"), video("b"));
  assert.deepStrictEqual([verdicts.a.kind, verdicts.a.score, verdicts.b.kind], ["think", 7, "think"]);
  assert.deepStrictEqual(freed.calls.filter((c) => / marks$/.test(c)), ["with marks", "without marks"]); // one request for both
  // The closer look leaves the marks out too, so it isn't junk again.
  await until(() => freed.local["s6:a"].deep && freed.local["s6:b"].deep);
  assert.strictEqual(freed.local["s6:a"].kind, "think");

  const junk = start({ local: { ...MARK }, kind: "junk:low" });
  assert.strictEqual((await junk.send("classify", video("a"))).verdicts.a.kind, "junk");
  assert.deepStrictEqual(junk.calls.filter((c) => / marks$/.test(c)).slice(0, 2), ["with marks", "without marks"]);

  // The second question fails: the first answer stays, and nothing is asked over.
  const fails = start({ local: { ...MARK }, marked: "junk:low", kind: "think:mid", plainFails: true });
  const answer = await fails.send("classify", video("a"));
  assert.deepStrictEqual([answer.verdicts.a.kind, answer.error], ["junk", null]);

  // One line of the second answer is missing, also when asked for again: that
  // video keeps its first answer.
  const misses = start({ local: { ...MARK }, marked: "junk:low", kind: "think:mid", plainMisses: 1 });
  const partly = (await misses.send("classify", video("a"), video("b"))).verdicts;
  assert.deepStrictEqual([partly.a.kind, partly.b.kind], ["junk", "think"]);

  // Without any marks it would be the same question.
  const none = start({ kind: "junk:low" });
  await none.send("classify", video("a"));
  assert.strictEqual(none.calls.filter((c) => c === "without marks").length, 1);
});

test("a mark made while Scout is asked again wins", async () => {
  let answerNow;
  const plainWaits = new Promise((resolve) => (answerNow = resolve));
  const app = start({ local: { ...MARK }, marked: "junk:low", kind: "think:mid", plainWaits });
  const asked = app.send("classify", video("a"));
  await until(() => app.calls.includes("without marks")); // being asked, no answer yet
  await app.listener({ type: "adjust", video: video("a"), action: "kind", kind: "learn" }, {});
  answerNow();
  const { verdicts } = await asked;
  assert.deepStrictEqual([verdicts.a.user, verdicts.a.kind, app.local["s6:a"].kind], ["kind", "learn", "learn"]);
});

test("Sage's junk checks come before Scout's idle jobs, all in a row", async () => {
  const SAGE = "gemma4:e4b-it-qat";
  const junk = { score: 0, kind: "junk", quality: "low", pv: 3, model: SCOUT, goals: ["history"], deep: true, t: 1 };
  const local = {
    "s6:j1": { ...junk }, "s6:j2": { ...junk },
    "s6:old": { score: 6, kind: "learn", model: SCOUT, goals: ["history"], deep: true, t: 1 }, // for recheckOld
    "lib:old": { id: "old", title: "Old" },
  };
  const app = start({ local, sync: { reviewOn: true }, tags: [{ name: SAGE }], kind: "learn:mid", cardKind: { [SAGE]: "think:mid" } });
  await app.send("lookup", video("j1"), video("j2"));
  await until(() => app.local["s6:old"].pv === 3);
  const cards = app.calls.filter((c) => /^card:/.test(c)).slice(0, 3);
  assert.deepStrictEqual(cards, [`card:${SAGE}`, `card:${SAGE}`, `card:${SCOUT}`]);
  assert.notStrictEqual(app.local["s6:j1"].kind, "junk"); // think, or learn once Sage's full look is done too
});

// What the AI called fun before the rules for essays about films, games and
// books (see artLook in background.js).
const SAGE_MODEL = "gemma4:e4b-it-qat";
const fun = (more = {}) => ({ score: 4, kind: "light", quality: "mid", pv: 3, model: SCOUT, goals: ["entertainment"], themes: ["film"], deep: true, t: 1, ...more });
const timeless = ({ t, ...v }) => v; // saving gives it a new time
const titled = (...ids) => Object.fromEntries(ids.map((id) => [`lib:${id}`, { id, title: `Thing ${id}` }]));

test("old fun is asked once more, and all of it can be put back", async () => {
  const local = {
    ...titled("a", "hand", "song", "rule"), "lib:rev": { id: "rev", title: "Some Film Review" },
    "s6:a": fun(), "s6:rev": fun(), "s6:notitle": fun(),
    "s6:hand": fun({ user: "kind" }),
    "s6:song": { score: 5, kind: "music", music: true, pv: 3, model: SCOUT, t: 1 },
    "s6:rule": fun({ rule: "x" }),
  };
  const before = JSON.parse(JSON.stringify(local));
  const app = start({ local, kind: "think:mid" });
  await until(() => local["s6:a"].art && local["s6:rev"].art);
  assert.deepStrictEqual([local["s6:a"].kind, local["s6:a"].score, local["s6:a"].wasFun.score], ["think", 7, 4]);
  // Plain talk stays fun, with the score it had.
  assert.deepStrictEqual(timeless(local["s6:rev"]), { ...timeless(before["s6:rev"]), fiction: true, art: 1 });
  for (const id of ["hand", "song", "rule", "notitle"]) assert.ok(!local[`s6:${id}`].art && !local[`s6:${id}`].wasFun, id);
  assert.strictEqual(app.calls.filter((c) => /^card:/.test(c)).length, 1); // once, for both

  assert.deepStrictEqual({ ...(await app.listener({ type: "undoArtLook" }, {})) }, { ok: true, videos: 1 });
  assert.deepStrictEqual(timeless(local["s6:a"]), { ...timeless(before["s6:a"]), art: 2 }); // nor by Sage
  assert.strictEqual((await app.send("lookup", video("a"))).verdicts.a.score, 4);
  await sleep(60);
  assert.strictEqual(app.calls.filter((c) => /^card:/.test(c)).length, 1); // and it's not asked again
});

test("fun that moved up is never hidden by a later look: it's fun again", async () => {
  const local = { ...titled("a"), "s6:a": fun() };
  // Scout says think; the closer look reads the page and says junk.
  const app = start({ local, sync: { reviewOn: true }, tags: [{ name: SAGE_MODEL }], kind: "think:mid", deepKind: "junk:low" });
  await until(() => local["s6:a"].refined && app.calls.includes("page"));
  const v = local["s6:a"];
  assert.deepStrictEqual([v.kind, v.score, v.art, v.wasFun, v.refined], ["light", 4, 1, undefined, SAGE_MODEL]);
  assert.deepStrictEqual([v.goals.join(), v.themes.join(), v.fast], ["entertainment", "film", "think"]);
});

test("nor does it end lower than it was, when the closer look says plain fun or news", async () => {
  for (const deepKind of ["fun:low", "news:low", "fun:mid"]) {
    const local = { ...titled("a"), "s6:a": fun() };
    start({ local, sync: { reviewOn: true }, tags: [{ name: SAGE_MODEL }], kind: "think:mid", deepKind });
    await until(() => local["s6:a"].refined);
    const v = local["s6:a"];
    assert.deepStrictEqual([v.kind, v.score, v.quality, v.art, v.wasFun], ["light", 4, "mid", 1, undefined], deepKind);
  }
});

test("the second look at fun never makes a video junk, music or news", async () => {
  for (const kind of ["junk:low", "news:high", "music:mid"]) {
    const local = { ...titled("a"), "s6:a": fun() };
    start({ local, kind });
    await until(() => local["s6:a"].art);
    assert.deepStrictEqual(timeless(local["s6:a"]), { ...timeless(fun()), art: 1 }, kind);
  }
});

test("Scout looks at its own fun, Sage at what Sage called fun, after all other work", async () => {
  const sages = { refined: SAGE_MODEL, model: SAGE_MODEL, fast: "think", fastQuality: "top", fastScore: 8, fastModel: SCOUT, fastPv: 3 };
  const local = {
    ...titled("scouts", "sages", "good", "old"),
    "s6:scouts": fun(), "s6:sages": fun(sages),
    "s6:good": { score: 7, kind: "learn", quality: "mid", pv: 3, model: SCOUT, goals: ["history"], themes: ["rome"], deep: true, t: 1 },
    "s6:old": { score: 6, kind: "learn", model: SCOUT, goals: ["history"], deep: true, t: 1 }, // for recheckOld
  };
  let first = null; // what was done when the first fun video was settled
  const set = new Proxy(local, {
    set(o, k, v) {
      if (!first && /^s6:(scouts|sages)$/.test(k) && v.art) first = { good: o["s6:good"].refined, old: o["s6:old"].pv, sages: o["s6:sages"].art };
      o[k] = v;
      return true;
    },
  });
  start({ local: set, sync: { reviewOn: true }, tags: [{ name: SAGE_MODEL }], kind: "learn:top" });
  await until(() => local["s6:sages"].art && local["s6:scouts"].refined);
  assert.deepStrictEqual(first, { good: SAGE_MODEL, old: 3, sages: undefined });
  const s = local["s6:sages"];
  assert.deepStrictEqual([s.kind, s.refined, s.fast, s.wasFun.kind], ["learn", SAGE_MODEL, "think", "light"]);
  // Sage's normal second look keeps the way back.
  assert.strictEqual(local["s6:scouts"].wasFun.score, 4);
});

test("a rest from video pages ends, also when the clock was ahead as it began", async () => {
  const day = new Date().toISOString().slice(0, 10);
  const asked = async (ahead) => {
    const app = start({ local: { pageFetches: { day, n: 1, restUntil: Date.now() + ahead } }, deepKind: "junk:low" });
    await app.send("classify", video("a"));
    await until(() => app.local["s6:a"] && app.local["s6:a"].deep);
    return app.asked.length;
  };
  assert.deepStrictEqual([await asked(3600000), await asked(-1000), await asked(30 * 3600000)], [0, 1, 1]);
});

test("Sage looks once at what Scout calls fun, if it may be an essay", async () => {
  const lib = (id, title, more = {}) => ({ [`lib:${id}`]: { id, title, channel: "Some Channel", ...more } });
  const local = {
    ...lib("essay", "Why this film works"), "s6:essay": fun({ art: 1 }),
    ...lib("turned", "A film breakdown"), "s6:turned": fun({ art: 1, fiction: true }), // Scout said learn or think
    ...lib("plain", "Why this film works, a review"), "s6:plain": fun({ art: 1 }),
    ...lib("theory", "Film Theory: how it ends"), "s6:theory": fun({ art: 1 }),
    ...lib("cats", "Cats fall over"), "s6:cats": fun({ art: 1, themes: ["cats"] }),
    ...lib("mine", "Why this film works too"), "s6:mine": fun({ art: 1, user: "kind" }),
    ...lib("sages", "Why that film works"), "s6:sages": fun({ art: 1, refined: SAGE_MODEL }),
    ...lib("asked", "Why no film works"), "s6:asked": fun({ art: 2 }),
  };
  const before = JSON.parse(JSON.stringify(local));
  const options = { local, sync: { reviewOn: true }, tags: [{ name: SAGE_MODEL }], cardKind: { [SAGE_MODEL]: "think:high" } };
  const app = start(options);
  await until(() => local["s6:essay"].refined && local["s6:turned"].refined);
  await sleep(60);
  for (const id of ["essay", "turned"]) {
    const v = local[`s6:${id}`];
    assert.deepStrictEqual([v.kind, v.score, v.fast, v.art, v.wasFun.score], ["think", 8, "light", 2, 4], id);
  }
  for (const id of ["plain", "theory", "cats", "mine", "sages", "asked"]) assert.deepStrictEqual(local[`s6:${id}`], before[`s6:${id}`], id);
  assert.strictEqual(app.reviewOrder.length, 2);
  assert.deepStrictEqual(app.toYouTube, []); // from the card alone
  assert.strictEqual((await app.send("lookup", video("essay"))).verdicts.essay.score, 8); // read back

  await app.listener({ type: "undoArtLook" }, {});
  await sleep(60);
  assert.deepStrictEqual(timeless(local["s6:essay"]), { ...timeless(before["s6:essay"]), art: 2 });
  assert.strictEqual(app.reviewOrder.length, 2); // for good
});

test("Putting it all back also stops the looks still to come", async () => {
  const lib = (id) => ({ [`lib:${id}`]: { id, title: `Why this film works ${id}` } });
  const local = { ...lib("a"), "s6:a": fun({ kind: "think", score: 8, art: 2, wasFun: fun({ art: 1 }) }), ...lib("b"), "s6:b": fun({ art: 1 }), ...lib("c"), "s6:c": fun(), ...lib("d"), "s6:d": fun({ user: "kind" }) };
  const app = start({ local, sync: { reviewOn: true }, tags: [{ name: SAGE_MODEL }], cardKind: { [SAGE_MODEL]: "think:high" } });
  assert.deepStrictEqual({ ...(await app.listener({ type: "undoArtLook" }, {})) }, { ok: true, videos: 1 });
  await sleep(120);
  for (const id of ["a", "b", "c"]) assert.deepStrictEqual(timeless(local[`s6:${id}`]), { ...timeless(fun()), art: 2 }, id);
  assert.ok(!local["s6:d"].art);
  assert.deepStrictEqual(app.reviewOrder, []);
});

test("Sage's look at a maybe essay only ever moves it up, and is asked once", async () => {
  for (const said of ["junk:low", "fun:low", "news:high", "music:mid"]) {
    const local = { "lib:a": { id: "a", title: "Why this film works" }, "s6:a": fun({ art: 1 }) };
    const app = start({ local, sync: { reviewOn: true }, tags: [{ name: SAGE_MODEL }], cardKind: { [SAGE_MODEL]: said } });
    await until(() => local["s6:a"].art === 2);
    assert.deepStrictEqual(timeless(local["s6:a"]), { ...timeless(fun()), art: 2 }, said);
    await sleep(40);
    assert.strictEqual(app.reviewOrder.length, 1, said);
  }
});

test("a mark made during Sage's look at a maybe essay wins, and videos on screen go first", async () => {
  const essay = () => ({ "lib:a": { id: "a", title: "Why this film works" }, "s6:a": fun({ art: 1 }) });
  const sage = { sync: { reviewOn: true }, tags: [{ name: SAGE_MODEL }], kind: "think:mid", slow: `card:${SAGE_MODEL}` };
  const marked = essay();
  const app = start({ local: marked, ...sage });
  await until(() => app.calls.includes(`card:${SAGE_MODEL}`));
  await app.listener({ type: "adjust", video: video("a"), action: "hide" }, {});
  await sleep(1700);
  assert.deepStrictEqual([marked["s6:a"].user, marked["s6:a"].wasFun, marked["s6:a"].art], ["hide", undefined, 1]);

  const local = essay();
  const busy = start({ local, ...sage });
  await until(() => busy.calls.includes(`card:${SAGE_MODEL}`));
  const at = Date.now();
  await busy.send("classify", video("b"));
  assert.ok(Date.now() - at < 700);
  await until(() => busy.calls.filter((c) => c === `card:${SAGE_MODEL}`).length > 1); // asked again later
});

test("a mark made during the second look at fun wins", async () => {
  const local = { ...titled("a"), "s6:a": fun() };
  const app = start({ local, kind: "think:mid", slow: `card:${SCOUT}` });
  await until(() => app.calls.includes(`card:${SCOUT}`));
  await app.listener({ type: "adjust", video: video("a"), action: "hide" }, {});
  await sleep(1700);
  assert.deepStrictEqual([local["s6:a"].user, local["s6:a"].wasFun, local["s6:a"].art], ["hide", undefined, undefined]);
});

test("videos on screen come before the second look at fun", async () => {
  const local = { ...titled("a"), "s6:a": fun() };
  const app = start({ local, kind: "think:mid" });
  await app.send("classify", video("b"));
  assert.ok(!local["s6:a"].art);
  await until(() => local["s6:a"].art);
});

const GB = 1e9;
const toReview = () => ({ "s6:r": { score: 7, kind: "learn", quality: "mid", pv: 3, model: SCOUT, goals: ["history"], deep: true, art: 1, t: 1 }, ...titled("r") });

test("Sage is found under the other names Ollama gives it", async () => {
  const look = async (...models) => {
    const app = start({ sync: { reviewOn: true }, tags: [{ name: SCOUT, size: 4.3 * GB }, ...models] });
    const { installed, found, tooBig } = await app.listener({ type: "reviewStatus" }, {});
    return installed ? found : tooBig ? `too big: ${tooBig}` : false;
  };
  assert.strictEqual(await look({ name: SAGE_MODEL, size: 6.1 * GB }), SAGE_MODEL);
  assert.strictEqual(await look({ name: "gemma4:latest", size: 6.6 * GB }), "gemma4:latest");
  assert.strictEqual(await look({ name: "gemma4:e4b", size: 6.6 * GB }), "gemma4:e4b");
  assert.strictEqual(await look({ name: "Gemma4:E4B-it-qat", size: 6.1 * GB }), "Gemma4:E4B-it-qat");
  // Its own first, then the smallest that fits.
  assert.strictEqual(await look({ name: "gemma4:e4b", size: 6.6 * GB }, { name: SAGE_MODEL, size: 6.1 * GB }), SAGE_MODEL);
  assert.strictEqual(await look({ name: "gemma4:e4b-it-q8_0", size: 9 * GB }, { name: "gemma4:latest", size: 6.6 * GB }), "gemma4:latest");
  assert.strictEqual(await look({ name: "gemma4:e4b", size: 9.5 * GB }), "too big: gemma4:e4b");
  // Not Sage: Scout's own, other sizes, and one that runs in the cloud.
  assert.strictEqual(await look({ name: "gemma4:e2b", size: 4.6 * GB }, { name: "gemma4:12b", size: 7.7 * GB }, { name: "gemma4:cloud", size: 400 }), false);
  assert.strictEqual(await look({ name: "gemma4:e4b-cloud", size: 400 }), false);
  assert.strictEqual(await look({ name: "gemma4:latest", size: 400, remote_host: "https://ollama.com:443" }), false);
});

test("a video is checked by the Sage that's there, whatever its name", async () => {
  const local = toReview();
  start({ local, sync: { reviewOn: true }, tags: [{ name: "gemma4:latest", size: 6.6 * GB }], kind: "learn:mid" });
  await until(() => local["s6:r"].refined);
  assert.strictEqual(local["s6:r"].refined, "gemma4:latest");
});

test("Sage starts once it's downloaded, with no new videos on the page", async () => {
  const local = toReview();
  const tags = [{ name: SCOUT, size: 4.3 * GB }];
  const app = start({ local, sync: { reviewOn: true }, tags, kind: "learn:mid" });
  assert.strictEqual((await app.listener({ type: "reviewStatus" }, {})).installed, false);
  await sleep(40);
  tags.push({ name: SAGE_MODEL, size: 6.1 * GB });
  await sleep(40);
  assert.ok(!local["s6:r"].refined);
  assert.strictEqual((await app.listener({ type: "reviewStatus" }, {})).installed, true); // the pill asks now and then
  await until(() => local["s6:r"].refined);
});

test("video pages are read signed out, and left alone after five that say nothing", async () => {
  const app = start({ deepKind: "junk:low" });
  await app.send("classify", video("a"));
  await until(() => app.asked.length);
  assert.deepStrictEqual([...new Set(app.asked)], ["omit"]);

  const seven = ["a", "b", "c", "d", "e", "f", "g"].map(video);
  for (const page of ["<html>Before you continue</html>", "elsewhere", "offline"]) {
    const none = start({ deepKind: "junk:low", page });
    await none.send("classify", ...seven);
    await until(() => Object.keys(none.local).filter((k) => /^s6:/.test(k) && none.local[k].deep).length === 7);
    // No connection says nothing about YouTube, so it's no reason to rest.
    assert.strictEqual(none.asked.length, page === "offline" ? 7 : 5, page);
    if (page === "offline") assert.ok(!none.local.pageFetches.restUntil);
    else assert.ok(none.local.pageFetches.restUntil > Date.now() + 3600000, page);
    // Junk still needs the page: without one, the first look stays.
    assert.strictEqual(none.local["s6:g"].kind, "light", page);
  }
});

const MUSIC_PAGE = PAGE.replace("Education", "Music");
const THEORY = "Music theory basics";

test("YouTube's Music category makes a song music, but not a lesson the AI calls learn", async () => {
  for (const [title, kind] of [[THEORY, "learn"], ["Thing r", "music"]]) {
    const local = toReview();
    local["lib:r"].title = title;
    start({ local, sync: { reviewOn: true }, tags: [{ name: SAGE_MODEL, size: 6.1 * GB }], page: MUSIC_PAGE, kind: "learn:high" });
    await until(() => local["s6:r"].refined);
    assert.strictEqual(local["s6:r"].kind, kind, title);
  }
});

test("saved lessons come back from music; songs and your own marks stay", async () => {
  const saved = song({ category: "Music", deep: true, refined: SAGE_MODEL, model: SAGE_MODEL, fast: "learn", fastScore: 7, fastQuality: "mid", fastModel: SCOUT, fastPv: 3 });
  const lib = (id, title) => ({ [`lib:${id}`]: { id, title, channel: "Teacher" } });
  const app = start({ local: {
    "s6:d": { ...saved }, ...lib("d", "Band - What Makes You Beautiful (Official Video)"),
    "s6:e": { ...saved }, "lib:e": { id: "e", title: "Learning to Fly", channel: "Band - Topic" },
    "s6:a": { ...saved }, ...lib("a", THEORY),
    "s6:b": { ...saved }, ...lib("b", "Flute for a quiet night"),
    "s6:c": { ...saved, user: "kind" }, ...lib("c", "My guitar lesson"),
  } });
  await until(() => app.local["s6:a"].kind === "learn");
  assert.deepStrictEqual([app.local["s6:a"].score, app.local["s6:b"].kind, app.local["s6:c"].kind], [7, "music", "music"]);
  assert.deepStrictEqual([app.local["s6:d"].kind, app.local["s6:e"].kind], ["music", "music"]); // named like a lesson, but a song by its title or channel
});

test("a saved lesson the AIs then call music again stays music, also after a restart", async () => {
  const local = { "s6:a": song({ category: "Music", deep: true, refined: SAGE_MODEL, model: SAGE_MODEL, fast: "learn", fastScore: 7, fastQuality: "mid", fastModel: SCOUT, fastPv: 3 }), "lib:a": { id: "a", title: THEORY, channel: "Teacher" } };
  const options = { local, sync: { reviewOn: true }, tags: [{ name: SAGE_MODEL, size: 6.1 * GB }], page: MUSIC_PAGE, kind: "light:mid" };
  start(options);
  await until(() => local["s6:a"].kind === "music" && local["s6:a"].t > 1 && local["s6:a"].refined);
  const settled = JSON.stringify(local["s6:a"]);
  const again = start(options);
  await sleep(120);
  assert.strictEqual(JSON.stringify(local["s6:a"]), settled);
  assert.deepStrictEqual(again.reviewOrder, []);
});

test("on a channel full of music, a lesson is still asked about", async () => {
  const local = { "s6:a": song(), "lib:a": { id: "a", title: "One", channel: "Teacher" }, "s6:b": song(), "lib:b": { id: "b", title: "Two", channel: "Teacher" } };
  const app = start({ local, kind: "learn:mid" });
  const { verdicts } = await app.send("lookup", { id: "s", title: "Three", channel: "Teacher" }, { id: "l", title: THEORY, channel: "Teacher" });
  assert.strictEqual(verdicts.s.rule, "music channel");
  assert.ok(!verdicts.l);
});

test("a lesson Scout calls music at first sight gets a closer look, a song doesn't", async () => {
  const app = start({ kind: "music", deepKind: "learn:mid", page: MUSIC_PAGE });
  await app.send("classify", { id: "l", title: THEORY, channel: "Teacher" }, { id: "s", title: "A song", channel: "Band" });
  await until(() => app.local["s6:l"].kind === "learn");
  await sleep(50);
  assert.strictEqual(app.local["s6:s"].kind, "music");
  assert.ok(!app.local["s6:s"].deep);
});

test("a sure lesson that Sage takes for music keeps Scout's call, never a 9; a song named like a lesson is music", async () => {
  for (const [title, kind] of [[THEORY, "learn"], ["Learning to Fly", "music"], ["Thing r", "music"]]) {
    const local = toReview();
    Object.assign(local["s6:r"], { score: 8, quality: "high" });
    local["lib:r"].title = title;
    const more = { sync: { reviewOn: true }, tags: [{ name: SAGE_MODEL, size: 6.1 * GB }], page: MUSIC_PAGE, kind: "music" };
    start({ local, ...more });
    await until(() => local["s6:r"].refined);
    const saved = JSON.stringify(local["s6:r"]);
    assert.strictEqual(local["s6:r"].kind, kind, title);
    if (kind === "learn") assert.strictEqual(local["s6:r"].score, 8);
    // Settled: the next start changes nothing and asks nobody.
    const next = start({ local, ...more });
    await sleep(60);
    assert.strictEqual(JSON.stringify(local["s6:r"]), saved);
    assert.strictEqual(next.reviewOrder.length, 0);
  }
});

test("a full library forgets the videos seen longest ago, never ones you opened or marked", async () => {
  const local = {};
  for (let i = 0; i < 30010; i++) local[`lib:v${i}`] = { id: `v${i}`, title: `T ${i}`, lastSeen: i + 1 };
  for (const id of ["v9", "v10"]) local[`go:${id}`] = { words: ["a"], light: false };
  local["watch:v0"] = { id: "v0", seconds: 60 };
  local["fb:v1"] = { id: "v1", vote: "up" };
  local["s6:v2"] = { score: 8, kind: "learn", quality: "high", pv: 3, user: "up", t: 1 };
  const app = start({ local });
  await app.send("classify", video("new"));
  await until(() => !local["lib:v9"]);
  assert.deepStrictEqual(["v0", "v1", "v2", "v3", "v9", "v10", "v30009"].map((id) => !!local[`lib:${id}`]), [true, true, true, false, false, true, true]);
  assert.ok(!local["go:v9"] && local["go:v10"]);
});

const watching = (verdict = {}, title = "Thing r") => {
  const local = toReview();
  Object.assign(local["s6:r"], { refined: SAGE_MODEL, model: SAGE_MODEL, fastPv: 3, ...verdict });
  local["lib:r"].title = title;
  return local;
};
const withSage = { sync: { reviewOn: true }, tags: [{ name: SAGE_MODEL, size: 6.1 * GB }] };
test("Sage writes search words once for the video you have open, and nobody asks YouTube", async () => {
  const local = watching();
  const app = start({ local, ...withSage });
  await sleep(40);
  assert.ok(!app.calls.some((c) => c.startsWith("search-words"))); // not by itself
  assert.strictEqual((await app.listener({ type: "deeperWords", id: "r" }, { tab: { id: 1 } })).coming, true);
  await until(() => local["go:r"]);
  assert.deepStrictEqual([...local["go:r"].words], ["One", "Two", "Three"]);
  const again = await app.listener({ type: "deeperWords", id: "r" }, { tab: { id: 1 } });
  assert.deepStrictEqual([...again.words], ["One", "Two", "Three"]);
  assert.deepStrictEqual(app.calls.filter((c) => c.startsWith("search-words")), [`search-words:${SAGE_MODEL}`]);
  assert.deepStrictEqual(app.toYouTube, []);
});
test("a video that turned out fun gets new search words, two of them", async () => {
  const local = watching({ kind: "light", score: 4 });
  local["go:r"] = { words: ["Old"], light: false };
  const app = start({ local, ...withSage });
  assert.strictEqual((await app.listener({ type: "deeperWords", id: "r" }, { tab: { id: 1 } })).coming, true);
  await until(() => local["go:r"].light);
  assert.deepStrictEqual([...local["go:r"].words], ["One", "Two"]);
});
test("no search words for music, heavy subjects or without Sage", async () => {
  const ask = async (local, more = withSage) => {
    const app = start({ local, ...more });
    const answer = await app.listener({ type: "deeperWords", id: "r" }, { tab: { id: 1 } });
    await sleep(40);
    assert.ok(!app.calls.some((c) => c.startsWith("search-words")));
    return JSON.stringify(answer);
  };
  assert.strictEqual(await ask(watching({ music: true, kind: "music" })), '{"words":null}');
  assert.strictEqual(await ask(watching({}, "Why Suicide Isn't the Answer")), '{"words":null}');
  assert.strictEqual(await ask(watching(), { sync: { reviewOn: false } }), '{"words":null}');
  assert.strictEqual(await ask(watching(), { sync: { reviewOn: true }, tags: [] }), '{"words":null}');
});
test("an answer without search words isn't asked for again", async () => {
  const local = watching();
  const app = start({ local, ...withSage, words: "" });
  await app.listener({ type: "deeperWords", id: "r" }, { tab: { id: 1 } });
  await until(() => app.calls.some((c) => c.startsWith("search-words")));
  await sleep(40);
  assert.strictEqual(JSON.stringify(await app.listener({ type: "deeperWords", id: "r" }, { tab: { id: 1 } })), '{"words":null}');
});
test("while you look at Go deeper its search words go before Sage's junk checks", async () => {
  const junk = { score: 0, kind: "junk", quality: "low", pv: 3, model: SCOUT, goals: ["history"], deep: true, t: 1 };
  const ids = ["j1", "j2", "j3", "j4", "j5"];
  const order = async (now) => {
    const local = { ...watching(), ...Object.fromEntries(ids.map((id) => [`s6:${id}`, { ...junk }])) };
    const app = start({ local, ...withSage, kind: "learn:mid", cardKind: { [SAGE_MODEL]: "think:mid" } });
    await Promise.all([app.send("lookup", ...ids.map((id) => video(id))), app.listener({ type: "deeperWords", id: "r", now }, { tab: { id: 1 } })]);
    await until(() => local["go:r"] && ids.every((id) => local[`s6:${id}`].kind !== "junk")); // think, or learn once Sage's full look is done too
    return app.calls.filter((c) => c.endsWith(`:${SAGE_MODEL}`)).slice(0, 6).indexOf(`search-words:${SAGE_MODEL}`);
  };
  const [pressed, not] = [await order(true), await order(false)];
  assert.ok(pressed <= 1, `asked for at once, came ${pressed}`); // one check may have started already
  assert.strictEqual(not, 5);
});

const SIDE = { argues: "Yes", opposite: "question: Is tea better?\nvideo says: yes\nother side: No, coffee wakes you up.\ntitle: Why Coffee Wins", decent: "Yes", search: '"Coffee is better than tea"', fits: "Yes" };
test("after the search words Sage writes the other side, once, and only the page's own titles are read for it", async () => {
  const local = watching({}, "Tea Is Better Than Coffee");
  const app = start({ local, ...withSage, side: { ...SIDE, pick: "[2, 3]", fits: (q) => (/Dull/.test(q) ? "No" : "Yes") } });
  const ask = (msg) => app.listener({ type: "deeperWords", id: "r", now: true, ...msg }, { tab: { id: 1 } });
  await ask();
  await until(() => local["go:r"]);
  assert.strictEqual((await ask()).sideComing, true);
  await until(() => local["go:r"].side);
  const got = JSON.parse(JSON.stringify(await ask()));
  assert.deepStrictEqual(got, { words: ["One", "Two", "Three"], side: { question: "Is tea better?", view: "No, coffee wakes you up.", searches: ["Coffee is better than tea", "Why Coffee Wins"] } });
  const results = [{ id: "r", title: "Tea Is Better Than Coffee" }, { id: "a", title: "Tea facts" }, { id: "b", title: "Why coffee wins" }, { id: "c", title: "Dull beans" }];
  const picks = () => ask({ type: "sidePicks", q: "Coffee is better than tea", results });
  assert.strictEqual((await picks()).coming, true);
  let answer;
  await until(async () => (answer = await picks()).picks);
  for (let i = 0; i < 50 && !(answer = await picks()).picks; i++) await sleep(10);
  assert.deepStrictEqual([...answer.picks], ["b"]);
  assert.strictEqual(app.calls.filter((c) => c === "side-pick").length, 1);
  // Another search than Sprout's own: not read.
  assert.strictEqual(JSON.stringify(await ask({ type: "sidePicks", q: "coffee", results })), '{"picks":null}');
  assert.deepStrictEqual(app.toYouTube, []);
});
test("no other side for sensitive subjects, fun, or when Sage says no; and it's asked only once", async () => {
  const run = async (verdict, title, side) => {
    const local = watching(verdict, title);
    const app = start({ local, ...withSage, side });
    const ask = () => app.listener({ type: "deeperWords", id: "r" }, { tab: { id: 1 } });
    await ask();
    await until(() => local["go:r"]);
    await ask();
    await sleep(60);
    const last = await ask();
    assert.ok(!last.side && !last.sideComing);
    return app.calls.filter((c) => c.startsWith("side-")).join();
  };
  assert.strictEqual(await run({}, "Why Vaccines Are Good", SIDE), "");
  assert.strictEqual(await run({ themes: ["genocide"] }, "What They Did", SIDE), "");
  assert.strictEqual(await run({ kind: "light", score: 4 }, "Tea Is Better", SIDE), "");
  assert.strictEqual(await run({}, "Tea Is Better", { ...SIDE, argues: "No" }), "side-argues");
  assert.strictEqual(await run({}, "Tea Is Better", { ...SIDE, decent: "No" }), "side-argues,side-opposite,side-decent");
  assert.strictEqual(await run({}, "Tea Is Better", { ...SIDE, search: "abortion facts" }), "side-argues,side-opposite,side-decent,side-search");
});
test("search words saved before the other side existed stay, and get one", async () => {
  const local = watching({}, "Tea Is Better Than Coffee");
  local["go:r"] = { words: ["Old"], light: false };
  const app = start({ local, ...withSage, side: SIDE });
  const first = await app.listener({ type: "deeperWords", id: "r" }, { tab: { id: 1 } });
  assert.strictEqual(JSON.stringify(first), '{"words":["Old"],"sideComing":true}');
  await until(() => local["go:r"].side);
  assert.deepStrictEqual([...local["go:r"].words], ["Old"]);
  assert.ok(!app.calls.some((c) => c.startsWith("search-words")));
});

test("the library is read once, then kept up to date from what changes", async () => {
  const changed = [];
  const rec = (id, more) => ({ id, title: `T ${id}`, lastSeen: 1, ...more });
  const learn = (score) => ({ score, kind: "learn", quality: { 6: "low", 7: "mid", 8: "high" }[score], pv: 3, goals: ["history"] });
  const local = { "lib:a": rec("a"), "s6:a": learn(7), "lib:b": rec("b"), "s6:b": learn(6), "watch:b": { id: "b", opens: 1 } };
  const app = start({ changed, local });
  const now = (changes) => changed.forEach((f) => f(changes, "local"));
  const list = async () => [...(await app.listener({ type: "library" }, {})).items].map((i) => [i.id, i.verdict && i.verdict.score, !!i.watch, i.musicKind || ""].join());
  now({ "lib:early": { newValue: rec("early") } }); // while the first read is under way
  assert.deepStrictEqual(await list(), ["a,7,false,", "b,6,true,", "early,,false,"]);
  assert.strictEqual((await app.listener({ type: "themes" }, {})).themes[0].videos, 2);
  local["lib:c"] = rec("c"); // nobody said so: not read again
  now({ "s6:early": { newValue: learn(8) }, "s6:a": { oldValue: learn(7), newValue: learn(6) }, "watch:b": { oldValue: {} }, "mk:b": { newValue: { kind: "calm" } }, other: { newValue: 1 } });
  assert.deepStrictEqual(await list(), ["early,8,false,", "a,6,false,", "b,6,false,calm"]);
  assert.strictEqual((await app.listener({ type: "themes" }, {})).themes[0].videos, 3);
  now({ "lib:b": { oldValue: rec("b") }, "s6:b": { oldValue: learn(6) }, "lib:a": { newValue: rec("a", { title: "New" }) } });
  const { items } = await app.listener({ type: "library" }, {});
  assert.deepStrictEqual([...items].map((i) => i.title), ["T early", "New"]);
});
