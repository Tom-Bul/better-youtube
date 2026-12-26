// Sharing: the real background scripts against a pretend browser and
// Ollama, and a pretend shared list that keeps what it's sent.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const S = require("../extension/src/share.js");
const F = require("../extension/src/filter.js");

const SRC = path.join(__dirname, "../extension/src");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check) {
  for (let i = 0; i < 300 && !(await check()); i++) await sleep(5);
  assert.ok(await check(), "timed out waiting");
}
const area = (store) => ({
  get: async (q) =>
    structuredClone(
      q === null
        ? { ...store }
        : Array.isArray(q)
          ? Object.fromEntries(q.filter((k) => k in store).map((k) => [k, store[k]]))
          : Object.fromEntries(Object.entries(q).map(([k, d]) => [k, k in store ? store[k] : d]))
    ),
  set: async (o) => void Object.assign(store, structuredClone(o)),
  remove: async (keys) => [].concat(keys).forEach((k) => delete store[k]),
});

const lib = (id, more) => ({ id, title: `Title ${id}`, channel: "Channel", durationSec: 600, durationText: "10:00", where: { home: 1 }, shown: { home: 1 }, ...more });
const learn = { score: 7, kind: "learn", quality: "mid", goals: ["history"], model: "gemma4:e2b-it-qat", pv: 3 };

// neutral: what the AI says when it isn't shown your marks.
function start({ local = {}, sync = {}, neutral = () => "learn:mid", consent = ["websiteContent", "browsingActivity"], server = true } = {}) {
  const prompts = [];
  const requests = [];
  const list = new Map();
  const net = { down: false };
  const listeners = [];
  const fetch = async (url, init = {}) => {
    url = String(url);
    const body = init.body ? JSON.parse(init.body) : null;
    if (url.startsWith("https://share.test")) {
      if (net.down) throw new TypeError("NetworkError");
      const where = url.replace("https://share.test/v1/", "");
      requests.push({ where, body: structuredClone(body) });
      const answer = (o, status = 200) => ({ ok: status === 200, status, json: async () => structuredClone(o) });
      if (where === "join") return body.code === "right code" ? answer({ ok: true }) : answer({ error: "wrong code" }, 403);
      if (where === "scores") {
        for (const v of body.videos) v.low ? list.delete(v.id) : list.set(v.id, v);
        return answer({ ok: true, saved: body.videos.length });
      }
      if (where === "forget") {
        const removed = list.size;
        list.clear();
        return answer({ ok: true, removed });
      }
      if (where === "videos" && (init.method !== "POST" || !/^[a-f0-9]{64}$/.test(body.token) || net.unknown)) return answer({ error: "not joined" }, 403);
      return answer({ videos: [...list.values()].map((v) => ({ ...v, sprouts: 1 })), people: 1, next: null });
    }
    if (net.aiDown && url.includes("localhost:11434")) throw new TypeError("NetworkError when attempting to fetch resource.");
    if (url.includes("/api/chat")) {
      const model = body.model;
      const text = body.messages[1].content;
      prompts.push(body);
      const titles = [...text.matchAll(/^v\d+: "Title ([^"]*)"/gm)].map((m) => m[1]);
      return { ok: true, json: async () => ({ message: { content: titles.map((t, i) => `v${i} ${neutral(t, model)} history`).join("\n") } }) };
    }
    if (url.includes("/api/tags")) return { ok: true, json: async () => ({ models: [{ name: "gemma4:e4b-it-qat" }, { name: "gemma4:e2b-it-qat" }] }) };
    if (url.includes("/watch?v=")) return { ok: true, text: async () => "" };
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(4), json: async () => ({ videos: [] }) };
  };
  const data = { list: consent, alarms: {} };
  const context = vm.createContext({
    BYT_REVIEW_TIMING: { idle: 0, rest: 0 },
    BYT_SHARE_SERVER: server ? "https://share.test" : "",
    console, setTimeout, clearTimeout, AbortController, AbortSignal, btoa, fetch, URL, crypto,
    browser: {
      storage: { local: area(local), sync: area(sync) },
      permissions: { getAll: async () => ({ data_collection: data.list }), onAdded: { addListener: (f) => (data.added = f) } },
      runtime: { getURL: (p) => p, getManifest: () => ({ version: "test" }), onMessage: { addListener: (f) => listeners.push(f) } },
      tabs: { sendMessage: async () => {} },
      alarms: { create: (name, info) => (data.alarms[name] = info), onAlarm: { addListener: (f) => (data.alarm = f) } },
    },
  });
  for (const f of ["account.js", "filter.js", "library.js", "quick.js", "musickind.js", "deeper.js", "other.js", "background.js", "backup.js", "share.js"]) vm.runInContext(fs.readFileSync(path.join(SRC, f), "utf8"), context);
  const send = async (type, more) => {
    const answers = listeners.map((l) => l({ type, ...more }, {})).filter((a) => a !== undefined);
    assert.strictEqual(answers.length, 1, `${type} needs exactly one answer`);
    return structuredClone(await answers[0]);
  };
  return { send, list, requests, prompts, local, net, data, context };
}

test("with sharing off nothing is asked, sent or looked up", async () => {
  const app = start({ local: { "lib:a": lib("a"), "s6:a": { ...learn, refined: "x", themes: ["rome"] } } });
  const { total, examples } = await app.send("sharePreview");
  assert.strictEqual(total, 1);
  assert.strictEqual(examples[0].title, "Title a");
  const s = await app.send("shareStatus");
  assert.deepStrictEqual([s.available, s.on, s.sent, s.checking], [true, false, 0, 1]);
  await sleep(50);
  assert.strictEqual(app.requests.length, 0);
  assert.ok(!("nt:a" in app.local));
});

test("without a server, sharing isn't offered", async () => {
  const app = start({ server: false });
  assert.strictEqual((await app.send("shareStatus")).available, false);
  assert.strictEqual((await app.send("shareSet", { on: true, code: "right code" })).ok, false);
  assert.strictEqual((await app.send("sharedVideos")).ok, false);
});

test("shares only good neutral scores, made without your marks", async () => {
  const local = {
    "fb:z": { id: "z", title: "My secret taste", vote: "good", kind: "deep", at: "2026-12-22" },
    "lib:good": lib("good"), "s6:good": { ...learn, themes: ["rome"] },
    "lib:taste": lib("taste"), "s6:taste": { ...learn, score: 8, quality: "high", refined: "x" }, // you like it, others wouldn't
    "lib:marked": lib("marked"), "s6:marked": { score: 1, user: "hide", ai: { ...learn }, aiScore: 7 },
    "lib:low": lib("low"), "s6:low": { ...learn, kind: "light", score: 4, art: 1 },
    "lib:song": lib("song"), "s6:song": { score: 5, kind: "music", music: true, pv: 3, model: "m" },
    "lib:opened": lib("opened", { where: { direct: 2, other: 1, home: 1 }, shown: undefined }), "s6:opened": { ...learn },
    "watch:good": { id: "good", opens: 3, played: 500, maxPos: 590, durationSec: 600 },
  };
  const app = start({ local, neutral: (t) => (t === "taste" ? "light:mid" : "learn:mid") });
  assert.strictEqual((await app.send("shareSet", { on: true, code: "nope" })).error, "wrong code");
  assert.strictEqual((await app.send("shareStatus")).on, false);
  assert.strictEqual((await app.send("shareSet", { on: true, code: "right code" })).ok, true);
  await until(() => "nt:taste" in local && "nt:marked" in local);
  const neutral = app.prompts.filter((p) => /"Title good"/.test(p.messages[1].content) && !/full check/.test(p.messages[0].content));
  assert.ok(neutral.length >= 1);
  assert.ok(neutral.every((p) => !p.messages[0].content.includes("My secret taste")));
  assert.strictEqual(local["nt:good"].model, "gemma4:e4b-it-qat");
  for (const id of ["low", "song", "opened"]) assert.ok(!(`nt:${id}` in local), id);

  vm.runInContext("BYT_SHARE_SEND()", app.context);
  await until(() => app.list.size === 2);
  assert.deepStrictEqual([...app.list.keys()].sort(), ["good", "marked"]);
  assert.deepStrictEqual(Object.keys(app.list.get("good")).sort(), ["channel", "goal", "id", "kind", "level", "model", "quality", "rules", "score", "seconds", "themes", "title"]);
  assert.ok(!/taste|opens|played|hide|user/.test(JSON.stringify(app.requests)));
  // Your own scores are untouched.
  assert.strictEqual(local["s6:marked"].user, "hide");
  assert.strictEqual(local["s6:taste"].kind, "learn");

  // The list: the video you hid stays out.
  const seen = await app.send("sharedVideos");
  assert.deepStrictEqual(seen.items.map((i) => i.id), ["good"]);
  assert.deepStrictEqual([seen.people, seen.items[0].by, seen.items[0].mine, seen.items[0].watch.opens], [1, 1, true, 3]);

  // Nothing changed: nothing is sent again. No longer good: taken back.
  const before = app.requests.filter((r) => r.where === "scores").length;
  await vm.runInContext("BYT_SHARE_SEND()", app.context);
  assert.strictEqual(app.requests.filter((r) => r.where === "scores").length, before);
  local["nt:good"] = { ...local["nt:good"], kind: "light", score: 4 };
  await vm.runInContext("BYT_SHARE_SEND()", app.context);
  assert.ok(!app.list.has("good"));
});

test("a shared 9 or 10 needs Sage and Scout, each without your marks", async () => {
  const local = { share: { on: true, joined: true, token: "f".repeat(64) } };
  const says = { both: ["top", "top"], sage: ["top", "mid"], close: ["high", "high"], fine: ["mid", "top"] };
  for (const id of Object.keys(says)) Object.assign(local, { [`lib:${id}`]: lib(id), [`s6:${id}`]: { ...learn, refined: "x" } });
  local["fb:z"] = { id: "z", title: "My secret taste", vote: "good", kind: "learn", at: "2026-12-22" };
  const app = start({ local, neutral: (t, model) => `learn:${(says[t] || ["mid", "mid"])[model.includes("e4b") ? 0 : 1]}` });
  await until(() => ["both", "sage", "close"].every((id) => local[`nt:${id}`] && "fast" in local[`nt:${id}`]));
  assert.ok(!("fast" in local["nt:fine"]), "Scout can't change this one");
  assert.deepStrictEqual([local["nt:both"].refined, local["nt:both"].fastModel, local["nt:both"].level], ["gemma4:e4b-it-qat", "gemma4:e2b-it-qat", 2]);
  assert.ok(app.prompts.every((p) => !/both|close/.test(p.messages[1].content) || !p.messages[0].content.includes("My secret taste")));
  await app.context.BYT_SHARE_SEND();
  assert.deepStrictEqual(Object.keys(says).map((id) => app.list.get(id).score), [10, 8, 9, 7]);
  assert.ok(!("fast" in app.list.get("both") || "refined" in app.list.get("both")), "only the outcome is sent");
  // Nothing left to ask.
  assert.strictEqual(app.context.BYT_SHARE_IDLE && (await app.context.BYT_SHARE_IDLE()), false);
});

test("Scout alone, or one model for both, gives no 9", async () => {
  const top = { ...learn, quality: "top", model: "m", level: 1 };
  assert.strictEqual(S.record(lib("a"), top, learn).score, 8);
  assert.strictEqual(S.wantsScout(top, S.record(lib("a"), top, learn)), false);
  const sage = { ...top, level: 2, refined: "m" };
  assert.strictEqual(S.wantsScout(sage, S.record(lib("a"), sage, learn)), true);
  for (const change of [{ fast: "light" }, { pv: 2 }, { quality: "mid" }, { kind: "news" }]) {
    const n = { ...sage, ...change };
    assert.strictEqual(S.wantsScout(n, S.record(lib("a"), n, learn)), false, JSON.stringify(change));
  }
  const local = { "lib:a": lib("a"), "s6:a": { ...learn, refined: "x" }, share: { on: true, joined: true, token: "f".repeat(64) } };
  const app = start({ local, sync: { model: "gemma4:e4b-it-qat" }, neutral: () => "learn:top" });
  await until(() => "nt:a" in local);
  assert.strictEqual(await app.context.BYT_SHARE_IDLE(), false);
  await app.context.BYT_SHARE_SEND();
  assert.deepStrictEqual([app.list.get("a").score, "fast" in local["nt:a"]], [8, false]);
});

test("fiction that looks like a deep dive isn't shared", () => {
  const neutral = { score: 9, kind: "deep", quality: "high", goals: ["science"], model: "m", pv: 2, level: 2 };
  assert.strictEqual(S.record(lib("a"), neutral, { ...learn, themes: ["science fiction", "lore"] }), null);
  assert.strictEqual(S.record(lib("a"), neutral, { ...learn, themes: ["physics"] }).score, 9);
});

test("sharing stays off when it's switched off while videos are being sent", async () => {
  for (let i = 0; i < 12; i++) {
    const local = { share: { on: true, joined: true, token: "f".repeat(64) } };
    for (let n = 0; n < 350; n++) Object.assign(local, { [`lib:${n}`]: lib(String(n)), [`nt:${n}`]: { ...learn, level: 2 } });
    const app = start({ local });
    const { local: store } = app.context.browser.storage;
    for (const m of ["get", "set"]) {
      const real = store[m];
      store[m] = async (q) => (await sleep(1), real(q));
    }
    // Switched off a little later each time after the first request.
    let off;
    const real = app.context.fetch;
    app.context.fetch = async (url, init) => {
      const answer = await real(url, init);
      if (String(url).endsWith("/scores")) off ||= sleep(i / 2).then(() => app.send("shareSet", { on: false }));
      return answer;
    };
    const sending = vm.runInContext("BYT_SHARE_SEND()", app.context);
    await until(() => off);
    await off;
    const sent = app.list.size;
    await sending;
    assert.strictEqual(local.share.on, false, `run ${i}`);
    assert.ok(app.list.size <= sent + 100, "at most the request already on its way");
  }
});

test("guesses don't count as your AI's score", () => {
  assert.ok(S.candidate(lib("a"), learn));
  assert.ok(S.candidate(lib("a"), { ...learn, kind: "light", quality: "high", score: 5 }));
  for (const v of [null, { ...learn, quick: "words" }, { ...learn, rule: "clip" }, { score: 7, fromChannel: true, model: "m" }, { score: 7 }]) {
    assert.ok(!S.candidate(lib("a"), v), JSON.stringify(v));
  }
});

test("switching off stops sending; deleting removes what was sent", async () => {
  const local = { "lib:a": lib("a"), "s6:a": { ...learn, refined: "x" }, "nt:a": { ...learn, level: 2 } };
  const app = start({ local });
  await app.send("shareSet", { on: true, code: "right code" });
  await until(() => app.list.size === 1);
  await app.send("shareSet", { on: false });
  local["lib:b"] = lib("b");
  local["nt:b"] = { ...learn, level: 2 };
  await vm.runInContext("BYT_SHARE_SEND()", app.context);
  assert.strictEqual(app.list.size, 1);

  app.net.down = true;
  assert.deepStrictEqual(await app.send("shareDelete"), { ok: false, error: "offline" });
  assert.ok(local.share.token, "the token is needed to delete later");
  app.net.down = false;
  assert.strictEqual((await app.send("shareDelete")).ok, true);
  assert.strictEqual(app.list.size, 0);
  assert.ok(!("share" in local));
});

test("taking the permission back in Firefox stops sharing", async () => {
  const local = { "lib:a": lib("a"), "nt:a": { ...learn, level: 2 }, share: { on: true, joined: true, token: "f".repeat(64) } };
  const app = start({ local, consent: [] });
  await vm.runInContext("BYT_SHARE_SEND()", app.context);
  assert.strictEqual(app.list.size, 0);
  assert.strictEqual(local.share.on, false);
  assert.strictEqual((await app.send("shareSet", { on: true, code: "right code" })).error, "no permission");
});

test("an update that drops Firefox's permission is noticed at once, and one switch brings sharing back", async () => {
  const local = { "lib:a": lib("a"), "nt:a": { ...learn, level: 2 }, share: { on: true, joined: true, token: "f".repeat(64) } };
  const app = start({ local, consent: [] });
  const s = await app.send("shareStatus");
  assert.deepStrictEqual([s.on, s.joined, s.error], [false, true, "permission taken back"]);
  app.data.list = ["websiteContent", "browsingActivity"];
  assert.strictEqual((await app.send("shareSet", { on: true, code: "" })).ok, true); // no code needed
  await until(() => app.list.size === 1);
  assert.strictEqual((await app.send("shareStatus")).error, null);
});

test("sharing starts even when Firefox's prompt closed the panel", async () => {
  const app = start({ consent: [] });
  await app.send("shareSet", { on: true, code: "right code", waitForPermission: true });
  assert.strictEqual((await app.send("shareStatus")).on, false);
  assert.strictEqual(app.requests.length, 0);
  app.data.list = ["websiteContent", "browsingActivity"];
  await app.data.added({});
  assert.strictEqual((await app.send("shareStatus")).on, true);
  // Asked, then switched off again: a later permission changes nothing.
  await app.send("shareSet", { on: true, code: "right code", waitForPermission: true });
  await app.send("shareSet", { on: false });
  await app.data.added({});
  assert.strictEqual((await app.send("shareStatus")).on, false);
});

test("everyone's videos need joining, and joining doesn't share yours", async () => {
  const app = start({ consent: [], local: { "lib:a": lib("a"), "s6:a": { ...learn, refined: "x" } } });
  app.list.set("x", { id: "x", title: "X", channel: "C", score: 8, kind: "learn" });
  const before = await app.send("sharedVideos");
  assert.deepStrictEqual([before.ok, before.error, before.items.length, app.requests.length], [false, "not joined", 0, 0]);
  assert.strictEqual((await app.send("shareJoin", { code: "nope" })).error, "wrong code");
  assert.strictEqual((await app.send("shareStatus")).joined, false);
  assert.strictEqual((await app.send("shareJoin", { code: "right code" })).ok, true);
  const s = await app.send("shareStatus");
  assert.deepStrictEqual([s.joined, s.on], [true, false]);
  assert.deepStrictEqual((await app.send("sharedVideos")).items.map((i) => i.id), ["x"]);
  await app.context.BYT_SHARE_IDLE();
  await app.context.BYT_SHARE_SEND();
  assert.ok(!app.requests.some((r) => r.where === "scores") && !("nt:a" in app.local));
  // Taken off the list by whoever runs it: no list, no sharing.
  app.net.unknown = true;
  const after = await app.send("sharedVideos", { force: true });
  assert.deepStrictEqual([after.ok, after.error, after.items.length, "shared" in app.local], [false, "not joined", 0, false]);
  assert.strictEqual((await app.send("shareStatus")).joined, false);
});

test("offline, the last list is still shown", async () => {
  const app = start({ local: { share: { joined: true, token: "f".repeat(64) } } });
  app.list.set("x", { id: "x", title: "X", channel: "C", score: 8, kind: "learn", goal: "science", seconds: 3700, level: 2 });
  app.list.set("y", { id: "y", title: "Y", channel: "Blocked", score: 8, kind: "learn" });
  app.local["block:blocked"] = { channel: "Blocked" };
  const first = await app.send("sharedVideos");
  assert.deepStrictEqual(first.items.map((i) => [i.id, i.durationText, i.mine]), [["x", "1:01:40", false]]);
  app.net.down = true;
  const again = await app.send("sharedVideos", { force: true });
  assert.deepStrictEqual([again.ok, again.items.length, again.error], [true, 1, "offline"]);
});

test("on YouTube the shared list is a first guess, and the server isn't told which videos you see", async () => {
  const entry = (id, more) => ({ id, title: id, channel: "C", score: 9, kind: "make", quality: "high", goal: "engineering", themes: ["bridges"], level: 2, ...more });
  const on = { joined: true, token: "f".repeat(64) };
  const shared = { at: Date.now(), people: 2, videos: ["new", "own", "hidden"].map((id) => entry(id)) };
  const local = { share: on, shared, "s6:own": { ...learn }, "s6:hidden": { score: 1, user: "hide" } };
  const app = start({ local });
  const look = (ids, where = app) => where.send("lookup", { videos: ids.map((id) => ({ id, title: `Title ${id}`, channel: "Someone" })) });
  const { quick, verdicts } = await look(["new", "own", "hidden", "unknown"]);
  assert.deepStrictEqual(quick.new, { score: 9, kind: "make", quality: "high", goals: ["engineering"], themes: ["bridges"], quick: "shared" });
  assert.deepStrictEqual([verdicts.own.kind, verdicts.hidden.user, "own" in quick, "hidden" in quick], ["learn", "hide", false, false]);
  assert.ok(!quick.unknown || quick.unknown.quick !== "shared");
  assert.ok(!("s6:new" in local), "a guess isn't saved as your score");
  assert.strictEqual(app.requests.length, 0);
  // Your own AI's answer is what's kept.
  const { verdicts: scored } = await app.send("classify", { videos: [{ id: "new", title: "Title new", channel: "Someone" }] });
  assert.deepStrictEqual([scored.new.kind, scored.new.quick, local["s6:new"].score], ["learn", undefined, 7]);

  // − and + count from the score you saw.
  local.shared.videos.push(entry("seen"));
  const other = start({ local: { share: on, shared: local.shared } });
  await other.send("adjust", { action: "nudge", delta: -1, video: { id: "seen", title: "Title seen", channel: "Someone" } });
  assert.deepStrictEqual([other.local["s6:seen"].score, other.local["s6:seen"].kind, other.local["s6:seen"].quick], [8, "make", undefined]);

  // Six hours later the whole list is fetched, for the next page.
  const later = start({ local: { share: on, shared: { ...shared, at: Date.now() - 7 * 3600e3 } } });
  later.list.set("fresh", entry("fresh"));
  assert.strictEqual((await look(["new"], later)).quick.new.quick, "shared");
  await until(async () => ((await look(["fresh"], later)).quick.fresh || {}).quick === "shared");
  assert.deepStrictEqual(later.requests.map((r) => [r.where, Object.keys(r.body)]), [["videos", ["token"]]]);
  // Not joined, or thrown out: nothing from the list.
  const out = start({ local: { shared } });
  assert.ok(((await look(["new"], out)).quick.new || {}).quick !== "shared");
  later.net.unknown = true;
  await later.send("sharedVideos", { force: true });
  assert.ok(((await look(["fresh"], later)).quick.fresh || {}).quick !== "shared");
});

test("when the server has had enough for today, the rest waits for tomorrow", async () => {
  const app = start({ local: { "lib:a": lib("a"), "nt:a": { ...learn, level: 2 }, share: { on: true, joined: true, token: "f".repeat(64) } } });
  const real = app.context.fetch;
  let asked = 0;
  app.context.fetch = async (url, init) => {
    if (!String(url).endsWith("/scores")) return real(url, init);
    asked++;
    return { ok: false, status: 429, json: async () => ({ error: "enough for today" }) };
  };
  await app.context.BYT_SHARE_SEND();
  await app.context.BYT_SHARE_SEND();
  assert.strictEqual(asked, 1);
  assert.deepStrictEqual([app.local.share.error, app.local.share.on, app.data.alarms.share], ["enough for today", true, undefined]);
  app.local.shareRun.day = "2020-01-01"; // the next day
  app.context.fetch = real;
  await app.context.BYT_SHARE_SEND();
  assert.strictEqual(app.list.size, 1);
});

// server/ is on main; a branch from before it has nothing to compare with.
const noServer = !fs.existsSync(path.join(__dirname, "../server/src/check.js"));
test("the server knows the same goals and kinds", { skip: noServer }, async () => {
  const { GOALS, KINDS, RULES } = await import("../server/src/check.js");
  assert.deepStrictEqual(GOALS, F.GOALS);
  assert.strictEqual(S.GOOD, 6);
  // The server goes first: it may know newer rules, never only older ones.
  assert.ok(RULES >= F.PROMPT_VERSION);
  for (const kind of F.GROWTH || ["learn", "deep"]) assert.ok(kind in KINDS, kind);
});

test("on-screen videos cancel a neutral batch, which is done again later", async () => {
  const local = { "lib:a": lib("a"), "s6:a": { ...learn, refined: "x" }, share: { on: true, joined: true, token: "f".repeat(64) } };
  const app = start({ local });
  // The first neutral request hangs until it's aborted.
  const real = app.context.fetch;
  let hung = false;
  app.context.fetch = (url, init) => {
    if (!hung && String(url).includes("/api/chat")) {
      hung = true;
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    }
    return real(url, init);
  };
  await until(() => hung);
  const { verdicts } = await app.send("classify", { videos: [{ id: "b", title: "Title b", channel: "Other" }] });
  assert.strictEqual(verdicts.b.kind, "learn");
  await until(() => "nt:a" in local);
});

test("videos keep their turn when the AI was off", async () => {
  const local = { share: { on: true, joined: true, token: "f".repeat(64) } };
  for (let n = 0; n < 60; n++) Object.assign(local, { [`lib:${n}`]: lib(String(n)), [`s6:${n}`]: { ...learn, refined: "x" } });
  const app = start({ local });
  app.net.aiDown = true;
  await app.context.BYT_SHARE_IDLE();
  await sleep(50);
  assert.ok(!Object.keys(local).some((k) => k.startsWith("nt:")));
  app.net.aiDown = false;
  await app.send("aiUp"); // the check that runs every 15 s
  await until(() => Object.keys(local).filter((k) => k.startsWith("nt:")).length === 60);
});

test("the wait between sends and the daily limit survive the background's sleep", async () => {
  const day = new Date().toISOString().slice(0, 10);
  const make = (shareRun) => start({ local: { "lib:a": lib("a"), "nt:a": { ...learn, level: 2 }, share: { on: true, joined: true, token: "f".repeat(64) }, shareRun } });
  const recent = make({ at: Date.now() - 60000, day, videos: 5 });
  await recent.send("shareStatus");
  await sleep(30);
  assert.strictEqual(recent.list.size, 0);
  const due = make({ at: Date.now() - 11 * 60000, day, videos: 5 });
  await due.send("shareStatus");
  await until(() => due.list.size === 1);
  assert.strictEqual(due.local.shareRun.videos, 6);
  const full = make({ at: 0, day, videos: 8000 });
  await full.context.BYT_SHARE_SEND();
  assert.strictEqual(full.list.size, 0);
  const tomorrow = make({ at: 0, day: "2020-01-01", videos: 8000 });
  await tomorrow.context.BYT_SHARE_SEND();
  assert.strictEqual(tomorrow.list.size, 1);
});

test("the first videos go out as soon as they have a neutral score", async () => {
  const app = start({ local: { "lib:a": lib("a"), "s6:a": { ...learn, refined: "x" }, shared: { at: Date.now(), people: 0, videos: [] } } });
  await app.send("shareSet", { on: true, code: "right code" });
  await until(() => app.list.size === 1);
  // The empty list saved before is out of date now.
  await until(() => app.local.shared.stale);
  assert.deepStrictEqual((await app.send("sharedVideos")).items.map((i) => i.id), ["a"]);
  assert.ok(!app.local.shared.stale);
  // The next ones wait for their round, and an alarm is set for it.
  Object.assign(app.local, { "lib:b": lib("b"), "s6:b": { ...learn, refined: "x" } });
  await app.context.BYT_SHARE_IDLE();
  await until(() => app.data.alarms.share);
  const s = await app.send("shareStatus");
  const due = app.local.shareRun.at + 10 * 60000;
  assert.deepStrictEqual([s.sent, s.waiting, s.nextAt], [1, 1, due]);
  assert.ok(app.data.alarms.share.when >= due && app.data.alarms.share.when < due + 5000);
  assert.strictEqual(app.list.size, 1);
});

test("each look at Everyone asks whether the list changed, and only gets it again when it did", async () => {
  const on = { joined: true, token: "f".repeat(64) };
  const entry = (id, more) => ({ id, title: id, channel: "C", score: 7, kind: "learn", themes: [], level: 1, ...more });
  const app = start({ local: { share: on, shareSent: { mine: "h", both: "h", no: "low" }, "lib:seen": lib("seen"), "lib:mine": lib("mine") } });
  // The list as the server keeps it, with a number for each state of it.
  const net = { version: 1000, videos: [entry("mine", { sprouts: 1 }), entry("both", { sprouts: 2 })], reads: [], wait: null };
  const real = app.context.fetch;
  app.context.fetch = async (url, init) => {
    if (!String(url).endsWith("/videos")) return real(url, init);
    const { have } = JSON.parse(init.body);
    net.reads.push(have ?? "all");
    if (net.wait) await net.wait;
    const body = have === net.version ? { same: true, version: have } : { videos: net.videos, people: 2, version: net.version, next: null };
    return { ok: true, status: 200, json: async () => structuredClone(body) };
  };
  const look = async () => (await app.send("sharedVideos")).items;
  const later = () => {
    app.local.shared.at -= 31000;
    if (app.local.sharedAt) app.local.sharedAt -= 31000;
  };
  assert.deepStrictEqual((await look()).map((i) => [i.id, i.by, i.sentByYou]), [["mine", 1, true], ["both", 2, true]]);
  await look(); // a moment later: not asked again
  assert.deepStrictEqual(net.reads, ["all"]);
  later();
  const saved = structuredClone(app.local.shared);
  assert.strictEqual((await look()).length, 2);
  assert.deepStrictEqual([net.reads, app.local.shared], [["all", 1000], saved], "nothing new: the saved list isn't written again");
  await look();
  assert.strictEqual(net.reads.length, 2);

  // Swaps on YouTube ask often: they get the saved list, and the server isn't asked.
  later();
  assert.strictEqual((await app.send("sharedVideos", { savedOnly: true })).items.length, 2);
  assert.strictEqual(net.reads.length, 2);
  // Six hours on, they do bring a new one.
  app.local.shared.at -= 7 * 3600000;
  app.local.sharedAt -= 7 * 3600000;
  await app.send("sharedVideos", { savedOnly: true });
  assert.strictEqual(net.reads.length, 3);

  // Someone else shares two videos. One is in your library too, but it isn't yours.
  net.videos.push(entry("seen", { sprouts: 1 }), entry("no", { sprouts: 3 }));
  net.version = 1001;
  later();
  assert.deepStrictEqual((await look()).slice(2).map((i) => [i.id, i.mine, i.sentByYou]), [["seen", true, false], ["no", false, false]]);

  // Your own videos went out: asked again at once.
  app.local.shared.stale = true;
  await look();
  assert.deepStrictEqual([net.reads.at(-1), app.local.shared.stale], [1001, undefined]);

  // A slow server doesn't hold up the page: the saved list, and the new one once it's there.
  let go;
  net.wait = new Promise((r) => (go = r));
  net.videos.push(entry("late", { sprouts: 1 }));
  net.version = 1002;
  later();
  assert.strictEqual((await look()).length, 4);
  go();
  await until(() => app.local.shared.videos.length === 5);
  assert.strictEqual((await look()).length, 5);

  // A list saved by an older Sprout has no number yet.
  delete app.local.shared.version;
  later();
  await look();
  assert.deepStrictEqual([net.reads.at(-1), app.local.shared.version], ["all", 1002]);
});

test("a restored backup still knows which shared videos are yours", async () => {
  const data = { share: { on: true, joined: true, token: "f".repeat(64) }, shareSent: { a: "h" }, "lib:a": lib("a") };
  const file = { app: "better-youtube", data };
  const fresh = start();
  assert.strictEqual((await fresh.send("importBackup", { file })).ok, true);
  assert.deepStrictEqual(fresh.local.shareSent, { a: "h" });
  // Joined again before restoring: the new place on the list has nothing yet.
  const joined = start({ local: { share: { joined: true, token: "e".repeat(64) } } });
  await joined.send("importBackup", { file });
  assert.ok(!("shareSent" in joined.local));
});

test("a round that's due goes out on the alarm, and is planned again when offline", async () => {
  const day = new Date().toISOString().slice(0, 10);
  const app = start({ local: { "lib:a": lib("a"), "nt:a": { ...learn, level: 2 }, share: { on: true, joined: true, token: "f".repeat(64), lastSent: 1 }, shareRun: { at: Date.now() - 11 * 60000, day, videos: 5 } } });
  app.net.down = true;
  app.data.alarm({ name: "share" });
  await until(() => app.data.alarms.share);
  assert.strictEqual(app.local.share.error, "offline");
  app.net.down = false;
  app.local.shareRun.at = 0;
  const again = start({ local: app.local }); // the background was stopped in between
  again.data.alarm({ name: "share" });
  await until(() => again.list.size === 1);
  assert.strictEqual(app.local.share.error, null);
});

test("your AI's no counts only for videos already on the list, and says nothing else", async () => {
  const no = { score: 4, kind: "light", quality: "mid", model: "m", level: 2, pv: 2 };
  const local = {
    share: { on: true, joined: true, token: "f".repeat(64) },
    shared: { at: Date.now(), people: 1, videos: [{ id: "listed" }, { id: "history" }] },
    "lib:listed": lib("listed"), "nt:listed": no,
    "lib:other": lib("other"), "nt:other": no,
    "lib:history": lib("history", { shown: undefined }), "nt:history": no,
  };
  const app = start({ local });
  await app.context.BYT_SHARE_SEND();
  await app.context.BYT_SHARE_SEND();
  const sent = app.requests.filter((r) => r.where === "scores");
  assert.deepStrictEqual(sent.map((r) => r.body.videos), [[{ id: "listed", low: true, level: 2, rules: 2 }]]);
  assert.strictEqual((await app.send("shareStatus")).sent, 0);

  // Gone from the list, then listed again by someone else: told again.
  await app.send("sharedVideos", { force: true });
  app.list.set("listed", { id: "listed", title: "T", channel: "C", score: 7, kind: "learn", level: 1 });
  await app.send("sharedVideos", { force: true });
  await app.context.BYT_SHARE_SEND();
  await app.context.BYT_SHARE_SEND();
  assert.strictEqual(app.requests.filter((r) => r.where === "scores").length, 2);
});
