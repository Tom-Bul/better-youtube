// Runs the real server and database on this computer, in Cloudflare's own
// runtime, and talks to it the way Sprout does.
import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTestHarness } from "wrangler";
import { cleanVideo } from "../src/check.js";

const configPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "../wrangler.jsonc");
const CODE = "correct horse battery";
async function start(secrets) {
  const s = createTestHarness({ workers: [{ configPath, secrets }] });
  await s.listen();
  return s;
}

let server;
before(async () => (server = await start({ JOIN_CODE: CODE })));
after(() => server.close());

// Each request from its own address, or the tests run into the rate limit.
let address = 0;
const from = () => ({ "CF-Connecting-IP": `10.0.${address >> 8}.${address++ & 255}` });
const token = (c) => c.repeat(64);
const id = (n) => `vid${String(n).padStart(8, "0")}`;
const video = (n, more) => ({ id: id(n), title: `Video ${n}`, channel: "Channel", seconds: 600, score: 7, kind: "learn", quality: "mid", goal: "history", themes: ["rome"], level: 1, rules: 2, ...more });
async function post(where, body) {
  const res = await server.fetch(`/v1/${where}`, { method: "POST", headers: from(), body: typeof body === "string" ? body : JSON.stringify(body) });
  return { status: res.status, ...(await res.json()) };
}
async function list(after) {
  const res = await server.fetch(`/v1/videos${after ? `?after=${after}` : ""}`, { headers: from() });
  return { status: res.status, headers: res.headers, ...(await res.json()) };
}
const find = async (n) => (await list()).videos.find((v) => v.id === id(n));

test("only Sprouts that know the code can share", async () => {
  assert.strictEqual((await post("join", { token: token("a"), code: "wrong code here" })).status, 403);
  assert.strictEqual((await post("scores", { token: token("a"), videos: [video(1)] })).status, 403);
  assert.strictEqual((await post("join", { token: token("a"), code: ` ${CODE} ` })).status, 200);
  assert.strictEqual((await post("scores", { token: token("a"), videos: [video(1)] })).saved, 1);
  assert.strictEqual((await find(1)).title, "Video 1");
});

test("nobody can join while no code is set, or a short one", async () => {
  for (const bindings of [{}, { JOIN_CODE: "short" }]) {
    const other = await start(bindings);
    for (const code of [undefined, "", "short"]) {
      const res = await other.fetch("/v1/join", { method: "POST", body: JSON.stringify({ token: token("a"), code }) });
      assert.strictEqual(res.status, 403);
      await res.text();
    }
    await other.close();
  }
});

test("only good videos are taken, and nobody is named", async () => {
  const bad = [video(2, { kind: "junk", score: 1 }), video(2, { kind: "light", score: 5 }), video(2, { kind: "light", score: 8 }), video(2, { score: 5 })];
  assert.strictEqual((await post("scores", { token: token("a"), videos: bad })).saved, 0);
  assert.strictEqual(await find(2), undefined);
  const text = JSON.stringify(await list());
  assert.ok(!/[a-f0-9]{64}/.test(text));
  assert.ok(!("sprout" in (await find(1))));
});

test("the closest check wins, then the lower of two scores", async () => {
  await post("join", { token: token("b"), code: CODE });
  await post("scores", { token: token("a"), videos: [video(3, { score: 8 })] });
  await post("scores", { token: token("b"), videos: [video(3, { score: 6 })] });
  let v = await find(3);
  assert.deepStrictEqual([v.score, v.sprouts], [6, 2]);
  await post("scores", { token: token("a"), videos: [video(3, { score: 9, kind: "deep", level: 2 })] });
  v = await find(3);
  assert.deepStrictEqual([v.score, v.kind, v.level, v.sprouts], [9, "deep", 2, 2]);
});

test("one Sprout alone can't take down or lift what several agree on", async () => {
  for (const c of ["c", "d", "e"]) await post("join", { token: token(c), code: CODE });
  for (const [c, score] of [["a", 7], ["b", 7], ["c", 7], ["d", 8]]) {
    await post("scores", { token: token(c), videos: [video(11, { score, level: 2 })] });
  }
  await post("scores", { token: token("e"), videos: [{ id: id(11), low: true, level: 2, rules: 2 }] });
  assert.deepStrictEqual([(await find(11)).score, (await find(11)).sprouts], [7, 4]);
  for (const c of ["c", "d", "e"]) await post("forget", { token: token(c) });
});

test("a Sprout can take back one video", async () => {
  await post("scores", { token: token("a"), videos: [video(9, { level: 2 })] });
  await post("scores", { token: token("b"), videos: [{ id: id(9), low: true, level: 1, rules: 2 }] });
  assert.strictEqual((await find(9)).sprouts, 1);
  await post("scores", { token: token("a"), videos: [{ id: id(9), low: true }] });
  assert.strictEqual(await find(9), undefined);
});

test("a closer check that finds a video isn't good takes it off the list", async () => {
  await post("scores", { token: token("a"), videos: [video(10, { level: 1 })] });
  await post("scores", { token: token("b"), videos: [{ id: id(10), low: true, level: 2, rules: 2 }] });
  assert.strictEqual(await find(10), undefined);
  // Claiming rules that don't exist yet doesn't bring it back.
  await post("scores", { token: token("a"), videos: [video(10, { level: 1, rules: 1000 })] });
  assert.strictEqual(await find(10), undefined);
  // An equally close check doesn't either: between equals the lower wins.
  await post("scores", { token: token("a"), videos: [video(10, { level: 2, rules: 1000 })] });
  assert.strictEqual(await find(10), undefined);
  await post("scores", { token: token("b"), videos: [video(10, { level: 2 })] });
  assert.strictEqual((await find(10)).sprouts, 2);
});

test("bad videos are dropped, the good ones in the batch are kept", async () => {
  const r = await post("scores", {
    token: token("a"),
    videos: [video(4), null, "x", { ...video(5), id: "../../etc" }, video(6, { score: 9 }), video(7, { kind: "constructor" }), video(8, { title: "" })],
  });
  assert.strictEqual(r.saved, 1);
  assert.strictEqual((await post("scores", { token: token("a"), videos: Array(101).fill(video(1)) })).status, 400);
  assert.strictEqual((await post("scores", "not json")).status, 400);
  assert.strictEqual((await post("scores", { token: "short", videos: [] })).status, 400);
  assert.strictEqual((await list("junk")).status, 400);
});

test("only known fields are stored", () => {
  const row = cleanVideo({ ...video(1), title: "a\u202eb\n c", watched: true, goal: "secret", themes: ["x", 4, ""], uploaded: 5 });
  assert.strictEqual(row.title, "a b c");
  assert.ok(!("watched" in row));
  assert.deepStrictEqual([row.goal, row.themes, row.uploaded], [null, '["x"]', null]);
});

test("a long list comes in pages, best first, with nothing missing or twice", async () => {
  for (let i = 0; i < 12; i++) {
    const videos = Array.from({ length: 100 }, (_, j) => video(1000 + i * 100 + j, { score: 6 + (j % 3) }));
    assert.strictEqual((await post("scores", { token: token("b"), videos })).saved, 100);
  }
  const all = [];
  let next;
  let pages = 0;
  do {
    const page = await list(next);
    all.push(...page.videos);
    next = page.next;
    pages++;
  } while (next);
  assert.ok(pages >= 3);
  assert.strictEqual(new Set(all.map((v) => v.id)).size, all.length);
  assert.ok(all.length >= 1200);
  assert.ok(all.every((v, i) => !i || all[i - 1].score >= v.score));
});

test("forget removes everything one Sprout sent and leaves the rest right", async () => {
  assert.strictEqual((await list()).people, 2);
  const r = await post("forget", { token: token("a") });
  assert.ok(r.removed >= 3);
  assert.strictEqual(await find(1), undefined);
  const { people } = await list();
  assert.strictEqual(people, 1);
  // Video 3 is back to what the other Sprout said.
  let next, v;
  do {
    const page = await list(next);
    v ||= page.videos.find((x) => x.id === id(3));
    next = page.next;
  } while (next);
  assert.deepStrictEqual([v.score, v.sprouts], [6, 1]);
  assert.strictEqual((await post("scores", { token: token("a"), videos: [video(1)] })).status, 403);
});

test("the browser may read answers from an extension", async () => {
  const res = await server.fetch("/v1/scores", { method: "OPTIONS" });
  assert.strictEqual(res.status, 204);
  assert.strictEqual(res.headers.get("Access-Control-Allow-Origin"), "*");
  assert.strictEqual((await list()).headers.get("Access-Control-Allow-Origin"), "*");
});

test("one address can't flood the server", async () => {
  const headers = { "CF-Connecting-IP": "192.0.2.1" };
  const answers = [];
  for (let i = 0; i < 70; i++) {
    const res = await server.fetch("/v1/nothing", { headers });
    answers.push(res.status);
    await res.text();
  }
  assert.ok(answers.includes(429));
  assert.strictEqual((await list()).status, 200);
});
