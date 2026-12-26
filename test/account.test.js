// Accounts: who is signed in, whose records are whose, and switching.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const A = require("../extension/src/account.js");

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

// One run of the background. local lives on between runs, as in Firefox.
function run(local, { slowAi = 0 } = {}) {
  const saved = [];
  const app = { restarted: 0, saved, local };
  let listener;
  const fetch = async (url, init = {}) => {
    if (String(url).includes("/api/chat")) {
      if (slowAi) await sleep(slowAi);
      const n = (JSON.parse(init.body).messages[1].content.match(/^v\d+:/gm) || []).length;
      return { ok: true, json: async () => ({ message: { content: Array.from({ length: n }, (_, i) => `v${i} learn:mid history`).join("\n") } }) };
    }
    return { ok: true, text: async () => "", arrayBuffer: async () => new ArrayBuffer(4), json: async () => ({ models: [] }) };
  };
  const context = vm.createContext({
    BYT_REVIEW_TIMING: { idle: 1e6, rest: 0 },
    BYT_SHARE_SERVER: "",
    BYT_RESTART: () => app.restarted++,
    console, clearTimeout,
    setTimeout: (f, ms) => (ms > 5000 ? setTimeout(f, ms).unref() : setTimeout(f, ms)), AbortController, AbortSignal, btoa, fetch, URL, crypto,
    Blob: class { constructor(parts) { app.file = JSON.parse(parts.join("")); } },
    browser: {
      storage: { local: area(local), sync: area({}) },
      downloads: { download: async (o) => saved.push(o.filename), search: async ({ id }) => [{ id, state: "complete", exists: true, fileSize: -1 }] },
      runtime: { getURL: (p) => p, getManifest: () => ({ version: "test" }), onMessage: { addListener: (f) => (listener = f) } },
      tabs: { sendMessage: async () => {} },
    },
  });
  context.URL = Object.assign(function () {}, { createObjectURL: () => "blob:x", revokeObjectURL() {} });
  for (const f of ["account.js", "filter.js", "library.js", "quick.js", "musickind.js", "deeper.js", "other.js", "background.js", "backup.js", "share.js"]) vm.runInContext(fs.readFileSync(path.join(SRC, f), "utf8"), context);
  app.send = async (type, more) => structuredClone(await listener({ type, ...more }, { tab: { id: 1 } }));
  return app;
}
const card = (id) => ({ id, title: `Title ${id}`, channel: `Channel ${id}` });

test("YouTube's number is the person's, also on another of their channels", () => {
  assert.strictEqual(A.identity(true, "111||"), "111");
  assert.strictEqual(A.identity(true, "222||111"), "111");
  assert.strictEqual(A.identity(false, "Vabc||"), null); // signed out
  assert.strictEqual(A.identity(true, ""), undefined); // signed in, but it doesn't say who
  assert.strictEqual(A.identity(undefined, undefined), undefined);
  const keys = Array.from({ length: 5000 }, (_, i) => A.hash(String(100000000000000000000n + BigInt(i))));
  assert.strictEqual(new Set(keys).size, 5000);
  assert.ok(keys.every((k) => /^[0-9a-f]{16}$/.test(k)));
});

test("the first account keeps what was there; others get their own space", () => {
  let r = {};
  assert.strictEqual(A.spaceOf(r, null), ""); // nobody signed in yet: as before accounts
  const tom = A.arrive(r, "tom", 10);
  assert.deepStrictEqual([tom.space, tom.first, tom.restart], ["", "owner", false]);
  r = tom.record;
  assert.strictEqual(A.arrive(r, "tom", 11).record, null);
  const ann = A.arrive(r, "ann", 20);
  assert.deepStrictEqual([ann.space, ann.first, ann.restart], ["ann", "new", true]);
  r = ann.record;
  assert.strictEqual(A.arrive(r, "tom", 15).stale, true); // a tab from before Ann signed in
  const out = A.arrive(r, null, 30);
  assert.deepStrictEqual([out.space, out.first, out.restart], ["guest", null, true]);
  const back = A.arrive(out.record, "ann", 40);
  assert.deepStrictEqual([back.space, back.first], ["ann", null]); // not new any more
  assert.strictEqual(A.arrive(back.record, "tom", 50).space, "");
  assert.strictEqual(A.arrive(back.record, "tom", 50).record.owner, "tom");
});

test("each space only sees and changes its own records", async () => {
  const all = { "lib:a": 1, "@ann|lib:a": 2, "@ann|lib:b": 3, "@guest|lib:c": 4, account: { owner: "tom" }, pageFetches: 5 };
  const tom = A.storeFor(area(all), Promise.resolve(""));
  const ann = A.storeFor(area(all), Promise.resolve("ann"));
  assert.deepStrictEqual(await tom.get(null), { "lib:a": 1, account: { owner: "tom" }, pageFetches: 5 });
  assert.deepStrictEqual(await ann.get(null), { "lib:a": 2, "lib:b": 3, account: { owner: "tom" }, pageFetches: 5 });
  assert.deepStrictEqual(await ann.get({ "lib:z": "none", "lib:a": 0 }), { "lib:z": "none", "lib:a": 2 });
  assert.deepStrictEqual(await ann.get(["lib:b"]), { "lib:b": 3 });
  await ann.remove("lib:a");
  await ann.set({ "lib:n": 6, pageFetches: 7 });
  assert.strictEqual(all["lib:a"], 1);
  assert.strictEqual(all["@ann|lib:a"], undefined);
  assert.strictEqual(all["@ann|lib:n"], 6);
  assert.strictEqual(all.pageFetches, 7); // the day's limit is for the browser
  assert.deepStrictEqual(A.only({ "lib:q": 1, "@ann|lib:r": 2 }, "ann"), { "lib:r": 2 });
});

test("names for backup files", () => {
  const r = { owner: "aabbccddeeff", names: { "": "Tom's  Kanał", ann: "../../x" } };
  assert.strictEqual(A.labelOf(r, ""), "tom-s-kanał");
  assert.strictEqual(A.labelOf(r, "ann"), "x"); // can't leave the folder
  assert.strictEqual(A.labelOf({ owner: "aabbccddeeff" }, ""), "account-aabbcc");
  assert.strictEqual(A.labelOf(r, "guest"), "signed-out");
  assert.strictEqual(A.labelOf({}, ""), "");
  // Two accounts with one name never share a file.
  const twins = { owner: "aabbccddeeff", names: { "": "Tom B.", c57146217909: "tom b", "0123456789ab": "Tom B" } };
  assert.strictEqual(A.labelOf(twins, ""), "tom-b");
  assert.strictEqual(A.labelOf(twins, "c57146217909"), "tom-b-c57146");
  assert.strictEqual(A.labelOf(twins, "0123456789ab"), "tom-b-012345");
  // The owner's name isn't known yet: it could turn out to be the same.
  assert.strictEqual(A.labelOf({ owner: "aabbccddeeff", names: { c57146217909: "Tom B" } }, "c57146217909"), "tom-b-c57146");
});

test("a visitor signs in and out again: nothing is mixed, and late work goes home", async () => {
  const local = { "lib:t1": { id: "t1", title: "Tom's" }, "s6:t1": { score: 8, kind: "learn", user: "good", pv: 3, t: 1 }, "fb:t1": { id: "t1", vote: "good" }, share: { on: true, joined: true, token: "x" } };
  let app = run(local, { slowAi: 400 });
  assert.deepStrictEqual(await app.send("account", { key: "tomkey", at: 10 }), { ok: true, first: "owner", hadLibrary: true });
  assert.strictEqual(app.restarted, 0);
  const late = app.send("classify", { videos: [card("late")], inSpace: "" }); // still scoring…
  await sleep(50);
  assert.strictEqual((await app.send("account", { key: "annkey", at: 20 })).switching, true); // …when Ann signs in
  assert.strictEqual((await app.send("library", { inSpace: "annkey" })).switching, true); // Tom's isn't shown to Ann
  await late;
  await until(() => app.restarted === 1);
  await until(() => local["s6:late"]);
  assert.ok(!Object.keys(local).some((k) => k.startsWith("@") && k.includes("late")));
  const before = structuredClone(Object.fromEntries(Object.entries(local).filter(([k]) => /^(lib|s6|fb|watch|share)/.test(k))));

  app = run(local);
  assert.strictEqual((await app.send("library", { inSpace: "annkey" })).items.length, 0);
  await app.send("lookup", { videos: [card("t1"), card("a1")], where: "home", inSpace: "annkey" });
  await app.send("feedback", { video: card("t1"), vote: "junk", inSpace: "annkey" });
  await until(() => local["@annkey|lib:a1"] && local["@annkey|s6:t1"]);
  assert.strictEqual(local["@annkey|s6:t1"].user, "junk");
  assert.strictEqual(local["@annkey|share"], undefined); // sharing starts off
  assert.strictEqual((await app.send("library", { inSpace: "" })).switching, true); // an old tab of Tom's
  assert.strictEqual((await app.send("account", { key: "tomkey", at: 5 })).stale, true);
  const mine = Object.fromEntries(Object.entries(local).filter(([k]) => /^(lib|s6|fb|watch|share)/.test(k)));
  assert.deepStrictEqual(structuredClone(mine), before);

  assert.strictEqual((await app.send("account", { key: "tomkey", at: 30 })).switching, true);
  await until(() => app.restarted === 1);
  app = run(local);
  const items = (await app.send("library", { inSpace: "" })).items;
  assert.ok(items.some((i) => i.id === "t1" && i.verdict.user === "good") && !items.some((i) => i.id === "a1"));
});

test("a clock that's put back doesn't make every page an old one", async () => {
  const local = { account: { owner: "tomkey", active: "", at: Date.now() + 1e9 } };
  const app = run(local);
  const now = Date.now() - 1000;
  assert.strictEqual((await app.send("account", { key: "annkey", at: now })).switching, true);
  assert.deepStrictEqual([local.account.active, local.account.at], ["annkey", now]);
});

test("backup files carry the account's name, and another account's isn't restored without asking", async () => {
  const lib = Object.fromEntries(["a", "b", "c"].map((id) => [`lib:${id}`, { id, title: id }]));
  const local = { ...lib, account: { owner: "tomkey1", active: "", at: 1, names: { "": "Tom" } } };
  const app = run(local);
  await app.send("backup");
  assert.match(app.saved[0], /^better-youtube\/backups\/backup-tom-[a-z]+day\.json$/);
  assert.strictEqual(app.saved[1], "better-youtube/backup-tom.json");
  assert.ok(!app.saved.includes("better-youtube/backup.json"));
  const file = app.file;
  assert.deepStrictEqual(file.account, { key: "tomkey1", label: "tom" });
  assert.ok(!("account" in file.data));

  local.account = { ...local.account, active: "annkey1" };
  const ann = run(local);
  assert.deepStrictEqual(await ann.send("importBackup", { file }), { ok: false, otherAccount: true, from: "tom", to: "account-annkey" });
  const old = { app: "better-youtube", data: file.data }; // from before accounts: the first account's
  assert.strictEqual((await ann.send("importBackup", { file: old })).otherAccount, true);
  assert.ok(!Object.keys(local).some((k) => k.startsWith("@annkey1|lib:")));
  assert.strictEqual((await ann.send("importBackup", { file, sure: true })).ok, true);
  assert.ok(local["@annkey1|lib:a"]);
  await ann.send("backup");
  assert.strictEqual(ann.saved[1], "better-youtube/backup-account-annkey.json");

  local.account = { ...local.account, active: "" };
  assert.strictEqual((await run(local).send("importBackup", { file: old })).ok, true); // Tom's own old one: no question
});

test("a backup restored after a reinstall belongs to its own account", async () => {
  const tom = A.hash("1");
  const local = {};
  const app = run(local);
  const file = { app: "better-youtube", account: { key: tom, label: "tom" }, data: { "lib:a": { id: "a", title: "a" } } };
  assert.strictEqual((await app.send("importBackup", { file })).ok, true);
  assert.deepStrictEqual(local.account, { owner: tom, active: "", names: { "": "tom" } });
  // Someone else signs in first: not theirs.
  assert.strictEqual((await app.send("account", { key: A.hash("2"), at: 5 })).switching, true);
  assert.strictEqual((await run(local).send("library", { inSpace: A.hash("2") })).items.length, 0);
});

test("before anyone signs in, everything is as it was", async () => {
  const local = { "lib:a": { id: "a", title: "a" } };
  const app = run(local);
  assert.strictEqual((await app.send("account", { key: null, at: 1 })).ok, true);
  assert.strictEqual((await app.send("library", { inSpace: "" })).items.length, 1);
  await app.send("backup");
  assert.strictEqual(app.saved[1], "better-youtube/backup.json");
});

// A YouTube page: account.js there, with a pretend background that belongs
// to whoever local.account says is active.
function page(local, cfg) {
  const got = [];
  const context = vm.createContext({
    console, setTimeout, clearTimeout, performance,
    location: { hostname: "www.youtube.com", reload() {} },
    document: { scripts: [], readyState: "complete", hidden: false, addEventListener() {}, querySelector: () => null },
    addEventListener() {},
    wrappedJSObject: { ytcfg: { get: (k) => cfg && cfg[k] } },
    browser: {
      storage: { local: area(local) },
      runtime: {
        id: "x",
        sendMessage: async (msg) => {
          const record = local.account || {};
          if (msg.type === "account") {
            const step = A.arrive(record, msg.key, msg.at);
            if (step.stale) return { stale: true };
            if (step.record) local.account = step.record;
            return { ok: true };
          }
          if (msg.inSpace !== (record.active || "")) return { switching: true };
          got.push([msg.inSpace, msg.type]);
          return { fine: true };
        },
      },
    },
  });
  context.window = context;
  vm.runInContext(fs.readFileSync(path.join(SRC, "account.js"), "utf8"), context);
  return { got, send: (type) => Promise.race([context.BYT_ACCOUNT.send({ type }), sleep(1500).then(() => "silence")]), quiet: () => context.BYT_ACCOUNT.isQuiet() };
}

test("what's on an old page never lands with the account that signed in after it", async () => {
  for (const cfg of [{ LOGGED_IN: true, DATASYNC_ID: "222||" }, null]) {
    const ann = A.hash("222");
    const local = { account: { owner: A.hash("111"), active: ann, seen: [ann], at: 1 } };
    const p = page(local, cfg); // null: a page that doesn't say whose it is
    assert.strictEqual((await p.send("lookup")).fine, true);
    assert.deepStrictEqual(p.got, [[ann, "lookup"]]);
    local.account = { ...local.account, active: "", at: Date.now() + 1000 }; // Tom is back
    assert.strictEqual(await p.send("lookup"), "silence");
    assert.strictEqual(p.quiet(), true);
    assert.strictEqual(p.got.length, 1);
  }
});
