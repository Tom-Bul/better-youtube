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
function start({ local = {}, sync = {}, slow, kind = "light" } = {}) {
  const calls = [];
  let listener;
  const fetch = async (url, init = {}) => {
    url = String(url);
    const step = async (name, ms = 1) => {
      calls.push(name);
      await sleep(slow === name ? 1500 : ms, init.signal);
    };
    if (url.includes("/api/chat")) {
      const body = JSON.parse(init.body);
      const deep = /full check of one video/.test(body.messages[0].content);
      await step(deep ? "model" : `card:${body.model}`);
      const keys = Object.keys(body.format.properties);
      const content = JSON.stringify(Object.fromEntries(keys.map((k) => [k, kind])));
      return { ok: true, json: async () => ({ message: { content } }) };
    }
    if (url.includes("timedtext")) {
      await step("transcript");
      const body = JSON.stringify({ events: [] });
      return { ok: true, text: async () => body, json: async () => JSON.parse(body) };
    }
    if (url.includes("/watch?v=")) {
      await step("page");
      return { ok: true, text: async () => PAGE };
    }
    if (url.includes("ytimg")) return { ok: true, arrayBuffer: async () => new ArrayBuffer(4) };
    return { ok: true, json: async () => ({ videos: [] }) };
  };
  const context = vm.createContext({
    console, setTimeout, clearTimeout, AbortController, AbortSignal, btoa, fetch, URL,
    browser: {
      storage: { local: area(local), sync: area(sync) },
      runtime: {
        getURL: (p) => p,
        getManifest: () => ({ version: "test" }),
        onMessage: { addListener: (f) => (listener = f) },
      },
      tabs: { sendMessage: async () => {} },
    },
  });
  for (const f of ["filter.js", "quick.js", "background.js"]) {
    vm.runInContext(fs.readFileSync(path.join(SRC, f), "utf8"), context);
  }
  const send = (type, ...videos) => listener({ type, videos }, { tab: { id: 1 } });
  return { send, calls, local, sync };
}

const video = (id) => ({ id, title: `Thing ${id}`, channel: `Channel ${id}` });

async function until(check) {
  for (let i = 0; i < 200 && !check(); i++) await sleep(5);
  assert.ok(check(), "timed out waiting");
}

for (const slow of ["page", "transcript", "model"]) {
  test(`a full check makes way for on-screen videos while its ${slow} is slow`, async () => {
    const app = start({ slow });
    await app.send("classify", video("a"));
    await until(() => app.calls.includes(slow));
    const before = Date.now();
    const { verdicts } = await app.send("classify", video("b"));
    assert.ok(Date.now() - before < 700, `waited ${Date.now() - before} ms`);
    assert.strictEqual(verdicts.b.score, 4);
    // The interrupted check is not lost: it starts over.
    await until(() => app.calls.filter((c) => c === "page").length >= 2);
  });
}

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
  assert.deepStrictEqual(app.calls, ["card:gemma4:x"]);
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
  assert.strictEqual(verdicts.old.kind, "gaming");
  assert.strictEqual(verdicts.old.score, 4);
});

test("a channel's average only counts for the model that gave it", async () => {
  const stats = { n: 6, sum: 48, sumSq: 384 };
  const same = start({ local: { "ch7:channel a": stats }, sync: { model: "gemma3:4b" } });
  assert.strictEqual((await same.send("lookup", video("a"))).verdicts.a.fromChannel, true);
  const other = start({ local: { "ch7:channel a": stats }, sync: { model: "gemma4:x" } });
  assert.strictEqual((await other.send("lookup", video("a"))).verdicts.a, undefined);
});
