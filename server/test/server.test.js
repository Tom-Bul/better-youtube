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
const ADMIN = "a longer code for the admin";
const READER = "9".repeat(64); // joined, shares nothing
before(async () => {
  server = await start({ JOIN_CODE: CODE, ADMIN_CODE: ADMIN });
  await post("join", { token: READER, code: CODE });
});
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
  const res = await server.fetch("/v1/videos", { method: "POST", headers: from(), body: JSON.stringify({ token: READER, after }) });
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
  assert.deepStrictEqual([v.score, v.kind, v.level, v.sprouts], [9, "learn", 2, 2]);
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
  await post("scores", { token: token("b"), videos: [{ id: id(10), low: true, level: 2, rules: 3 }] });
  assert.strictEqual(await find(10), undefined);
  // Claiming rules that don't exist yet doesn't bring it back.
  await post("scores", { token: token("a"), videos: [video(10, { level: 1, rules: 1000 })] });
  assert.strictEqual(await find(10), undefined);
  // An equally close check doesn't either: between equals the lower wins.
  await post("scores", { token: token("a"), videos: [video(10, { level: 2, rules: 1000 })] });
  assert.strictEqual(await find(10), undefined);
  await post("scores", { token: token("b"), videos: [video(10, { level: 2, rules: 3 })] });
  assert.strictEqual((await find(10)).sprouts, 2);
});

test("bad videos are dropped, the good ones in the batch are kept", async () => {
  const r = await post("scores", {
    token: token("a"),
    videos: [video(4), null, "x", { ...video(5), id: "../../etc" }, video(6, { score: 11 }), video(7, { kind: "constructor" }), video(8, { title: "" })],
  });
  assert.strictEqual(r.saved, 1);
  assert.strictEqual((await post("scores", { token: token("a"), videos: Array(101).fill(video(1)) })).status, 400);
  assert.strictEqual((await post("scores", "not json")).status, 400);
  assert.strictEqual((await post("scores", { token: "short", videos: [] })).status, 400);
  assert.strictEqual((await list("junk")).status, 400);
});

test("learn, make and think go from 6 to 10; an old deep dive becomes think or learn", () => {
  for (const kind of ["learn", "make", "think"]) {
    for (const score of [6, 10]) assert.deepStrictEqual([cleanVideo(video(1, { kind, score })).kind, cleanVideo(video(1, { kind, score })).score], [kind, score]);
    for (const score of [5, 11]) assert.strictEqual(cleanVideo(video(1, { kind, score })), null);
  }
  const deep = (goal) => cleanVideo(video(1, { kind: "deep", score: 9, goal }));
  for (const goal of ["philosophy", "psychology", "self-improvement", "politics & society"]) assert.strictEqual(deep(goal).kind, "think");
  for (const goal of ["history", "maths", undefined, "nonsense"]) assert.strictEqual(deep(goal).kind, "learn");
  assert.strictEqual(deep("history").score, 9);
  for (const kind of ["news", "light", "junk", "gaming", "music", "low", "constructor"]) assert.strictEqual(cleanVideo(video(1, { kind })), null);
  assert.deepStrictEqual([cleanVideo(video(1, { quality: "top" })).quality, cleanVideo(video(1, { rules: 9 })).rules], ["top", 3]);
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

const admin = (action, body) => post(`admin/${action}`, { code: ADMIN, ...body });
const everything = async () => {
  const videos = [];
  let next = null;
  let first;
  do {
    const page = await admin("list", next ? { after: next } : {});
    first ||= page;
    videos.push(...page.videos);
    next = page.next;
  } while (next);
  return { ...first, videos };
};
const onList = async (n) => (await everything()).videos.find((v) => v.id === id(n));

test("the admin page needs its own, longer code", async () => {
  const actions = [["list", {}], ["video", { id: id(1), removed: true }], ["sprout", { id: "0".repeat(64), removed: true }]];
  for (const [action, body] of actions) {
    for (const code of [undefined, "", CODE, "a longer code for the admim"]) assert.strictEqual((await post(`admin/${action}`, { ...body, code })).status, 403);
  }
  // Not set, too short, or the same as the join code: nobody gets in.
  for (const secrets of [{ JOIN_CODE: CODE }, { JOIN_CODE: CODE, ADMIN_CODE: "only 15 letters" }, { JOIN_CODE: ADMIN, ADMIN_CODE: ` ${ADMIN}` }]) {
    const other = await start(secrets);
    for (const code of [undefined, "", "only 15 letters", ADMIN]) {
      const res = await other.fetch("/v1/admin/list", { method: "POST", body: JSON.stringify({ code }) });
      assert.strictEqual(res.status, 403);
      await res.text();
    }
    await other.close();
  }
  for (const body of [{ id: "short", removed: true }, { id: id(1) }, { id: id(1), removed: "yes" }]) assert.strictEqual((await admin("video", body)).status, 400);
  assert.strictEqual((await admin("sprout", { id: id(1), removed: true })).status, 400);
  assert.strictEqual((await admin("nothing", { id: id(1), removed: true })).status, 400);
});

test("only Sprouts that joined can read the list", async () => {
  assert.deepStrictEqual(await post("videos", { token: token("7") }), { status: 403, error: "not joined" });
  assert.strictEqual((await post("videos", {})).status, 400);
  assert.strictEqual((await post("videos", { token: READER, after: "nonsense" })).status, 400);
  const mine = await post("videos", { token: READER });
  assert.ok(mine.status === 200 && mine.videos.length);
  // Just opening the address, as Sprout 0.26 did, gives nothing.
  const open = await server.fetch("/v1/videos", { headers: from() });
  assert.deepStrictEqual([open.status, await open.json()], [404, { error: "not found" }]);
});

test("a Sprout can ask whether anything changed, without getting the whole list again", async () => {
  const ask = (have) => post("videos", { token: READER, have });
  await post("join", { token: token("e"), code: CODE });
  await post("join", { token: token("6"), code: CODE });
  const first = (await list()).version;
  assert.deepStrictEqual(await ask(first), { status: 200, same: true, version: first });
  // Someone shares a video: the next look gets it, with a new number.
  await post("scores", { token: token("e"), videos: [video(950)] });
  const next = await ask(first);
  assert.ok(next.version > first && next.videos.some((v) => v.id === id(950)));
  // The same video again, or a "no" to one nobody shared, changes nothing.
  await post("scores", { token: token("e"), videos: [video(950), { id: id(951), low: true }] });
  assert.strictEqual((await ask(next.version)).same, true);
  // Another Sprout agreeing, a video taken off by hand, and someone leaving do.
  let had = next.version;
  const changes = [
    () => post("scores", { token: token("6"), videos: [video(950)] }),
    () => admin("video", { id: id(950), removed: true }),
    () => admin("video", { id: id(950), removed: false }),
    () => post("scores", { token: token("6"), videos: [{ id: id(950), low: true, level: 2, rules: 2 }] }),
    () => post("forget", { token: token("6") }),
    () => post("forget", { token: token("e") }),
  ];
  for (const [i, change] of changes.entries()) {
    await change();
    const { same, version, videos } = await ask(had);
    assert.ok(!same && version > had && Array.isArray(videos), `change ${i}`);
    had = version;
  }
  // Anything else than the right number gets the list, and only members may ask.
  for (const have of [0, "x", null, String(had)]) assert.ok(Array.isArray((await ask(have)).videos));
  assert.strictEqual((await post("videos", { token: token("7"), have: had })).error, "not joined");
});

test("a removed channel stays off, new videos too, until it's put back", async () => {
  await post("join", { token: token("e"), code: CODE });
  const theirs = (n) => video(n, { channel: "Loud \"Channel\"", score: 9, kind: "deep" });
  await post("scores", { token: token("e"), videos: [theirs(800), video(801, { score: 9, kind: "deep" })] });
  assert.strictEqual((await admin("channel", { id: 'Loud "Channel"', removed: true })).status, 200);
  await post("scores", { token: token("e"), videos: [theirs(802)] });
  assert.deepStrictEqual([await onList(800), await onList(802), !!(await onList(801))], [undefined, undefined, true]);
  assert.deepStrictEqual((await everything()).removedChannels.map((c) => c.id), ['Loud "Channel"']);
  await admin("channel", { id: 'Loud "Channel"', removed: false });
  assert.deepStrictEqual([!!(await onList(800)), !!(await onList(802)), (await everything()).removedChannels.length], [true, true, 0]);
  for (const id of ["", 5, "x".repeat(201)]) assert.strictEqual((await admin("channel", { id, removed: true })).status, 400);
  await post("forget", { token: token("e") });
});

test("the privacy note is there for everyone", async () => {
  const res = await server.fetch("/privacy", { headers: from() });
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get("Content-Type"), /text\/html/);
  assert.match(await res.text(), /privacy note/);
});

test("a removed video stays off until it's put back", async () => {
  for (const c of ["c", "d"]) await post("join", { token: token(c), code: CODE });
  await post("scores", { token: token("c"), videos: [video(700)] });
  assert.strictEqual((await onList(700)).by.length, 1);
  assert.strictEqual((await admin("video", { id: id(700), removed: true })).status, 200);
  await post("scores", { token: token("d"), videos: [video(700, { score: 9, kind: "deep", level: 2 })] });
  assert.strictEqual(await onList(700), undefined);
  assert.deepStrictEqual((await everything()).removedVideos.map((v) => [v.id, v.title]), [[id(700), "Video 700"]]);
  await admin("video", { id: id(700), removed: false });
  const v = await onList(700);
  assert.deepStrictEqual([v.score, v.by.length], [9, 2]);
  assert.deepStrictEqual((await everything()).removedVideos, []);
});

test("a removed Sprout counts for nothing and can't come back by itself", async () => {
  await post("scores", { token: token("c"), videos: [video(701), video(702, { score: 8 })] });
  await post("scores", { token: token("d"), videos: [video(702, { score: 6 })] });
  const before = await list();
  const who = (await onList(701)).by[0];
  assert.strictEqual((await admin("sprout", { id: who, removed: true })).status, 200);
  assert.strictEqual(await onList(701), undefined);
  assert.deepStrictEqual([(await onList(702)).score, (await onList(702)).by.length], [6, 1]);
  assert.strictEqual((await list()).people, before.people - 1);
  assert.strictEqual((await post("scores", { token: token("c"), videos: [video(703)] })).error, "not joined");
  assert.strictEqual((await post("join", { token: token("c"), code: CODE })).error, "removed");
  assert.ok((await everything()).sprouts.find((s) => s.id === who).removed);
  // Another Sprout's no isn't held up by what the removed one said.
  await post("scores", { token: token("d"), videos: [{ id: id(701), low: true }] });
  // Put back: what it shared counts again.
  await admin("sprout", { id: who, removed: false });
  assert.deepStrictEqual((await onList(701)).by, [who]);
  assert.strictEqual((await onList(702)).by.length, 2);
  assert.strictEqual((await post("join", { token: token("c"), code: CODE })).status, 200);
  // Removed Sprouts can still delete their data, and stay removed.
  await admin("sprout", { id: who, removed: true });
  assert.ok((await post("forget", { token: token("c") })).removed >= 2);
  const s = (await everything()).sprouts.find((x) => x.id === who);
  assert.deepStrictEqual([!!s.removed, s.videos, s.joined], [true, 0, null]);
  assert.strictEqual((await post("join", { token: token("c"), code: CODE })).error, "removed");
});

test("each friend has a code of their own, which can be switched off and on", async () => {
  assert.strictEqual((await admin("invite", {})).status, 400);
  const made = await admin("invite", { name: " Ann " });
  assert.match(made.invite, /^([A-HJ-NP-Z2-9]{4}-){3}[A-HJ-NP-Z2-9]{4}$/);
  const other = await admin("invite", { name: "Ben" });
  const info = async (of = made) => (await everything()).invites.find((i) => i.id === of.id);
  assert.ok(!JSON.stringify(await everything()).includes(made.invite), "only its hash is kept");
  assert.deepStrictEqual([(await info()).name, (await info()).sprouts, (await info()).off], ["Ann", 0, null]);

  // Typed in small letters, without the lines, works too.
  assert.strictEqual((await post("join", { token: token("f"), code: `${made.invite.slice(0, 18)}` })).error, "wrong code");
  assert.strictEqual((await post("join", { token: token("f"), code: ` ${made.invite.toLowerCase().replaceAll("-", " ")} ` })).status, 200);
  assert.strictEqual((await post("join", { token: token("0"), code: other.invite })).status, 200);
  await post("scores", { token: token("f"), videos: [video(900), video(901, { score: 6 })] });
  await post("scores", { token: token("0"), videos: [video(901, { score: 8 })] });
  const ann = (await onList(900)).by[0];
  await post("scores", { token: token("f"), videos: [{ id: id(902), low: true }, { id: id(12), low: true }] });
  const { invite, videos, average, noes } = (await everything()).sprouts.find((s) => s.id === ann);
  assert.deepStrictEqual([invite, videos, average, noes], [made.id, 2, 6.5, 0]); // a no to what nobody shared isn't kept

  // Off: Ann is out and what only Ann shared is gone. Ben and the rest aren't touched.
  const { people } = await list();
  await admin("invite", { id: made.id, removed: true });
  assert.deepStrictEqual([await onList(900), (await onList(901)).score, (await list()).people], [undefined, 8, people - 1]);
  for (const [where, body] of [["videos", {}], ["scores", { videos: [video(902)] }]]) assert.strictEqual((await post(where, { token: token("f"), ...body })).error, "not joined");
  for (const c of ["f", "1"]) assert.strictEqual((await post("join", { token: token(c), code: made.invite })).error, "wrong code");
  assert.strictEqual((await post("videos", { token: token("0") })).status, 200);
  assert.strictEqual((await list()).status, 200);

  // On again: everything is back.
  await admin("invite", { id: made.id, removed: false });
  assert.deepStrictEqual([(await onList(900)).by, (await onList(901)).score, (await list()).people], [[ann], 6, people]);
  assert.strictEqual((await post("videos", { token: token("f") })).status, 200);

  // Off, and a new code instead: the same Sprout is back with it.
  await admin("invite", { id: made.id, removed: true });
  const again = await admin("invite", { name: "Ann again" });
  assert.strictEqual((await post("join", { token: token("f"), code: again.invite })).status, 200);
  assert.deepStrictEqual([(await onList(900)).by, (await info(again)).sprouts, (await info()).sprouts], [[ann], 1, 0]);
  // Removed by hand: no code helps, and switching codes doesn't undo it.
  await admin("sprout", { id: ann, removed: true });
  for (const removed of [true, false]) await admin("invite", { id: again.id, removed });
  assert.strictEqual((await post("join", { token: token("f"), code: again.invite })).error, "removed");
  assert.strictEqual(await onList(900), undefined);
  for (const c of ["f", "0"]) await post("forget", { token: token(c) });
  // Nobody uses it: it's deleted, name and all.
  await admin("invite", { id: other.id, removed: true });
  assert.strictEqual(await info(other), undefined);
  assert.strictEqual((await post("join", { token: token("0"), code: other.invite })).error, "wrong code");
});

test("a friend's code works for five Sprouts, and leaving makes room", async () => {
  const { invite } = await admin("invite", { name: "Many computers" });
  const mine = (n) => String(n).padStart(64, "0");
  for (let n = 1; n <= 5; n++) assert.strictEqual((await post("join", { token: mine(n), code: invite })).status, 200);
  assert.strictEqual((await post("join", { token: mine(6), code: invite })).error, "code used up");
  assert.strictEqual((await post("join", { token: mine(5), code: invite })).status, 200); // already in
  await post("forget", { token: mine(1) });
  assert.strictEqual((await post("join", { token: mine(6), code: invite })).status, 200);
  for (let n = 2; n <= 6; n++) await post("forget", { token: mine(n) });
});

test("one Sprout can't use up the day for everyone, and sending the same again is free", async () => {
  await post("join", { token: token("e"), code: CODE });
  const batch = (n) => Array.from({ length: 100 }, (_, j) => video(20000 + n * 100 + j));
  let n = 0;
  while ((await post("scores", { token: token("e"), videos: batch(n) })).status === 200 && n < 40) n++;
  assert.strictEqual(n, 25); // 2,500 new videos
  assert.deepStrictEqual(await post("scores", { token: token("e"), videos: batch(n) }), { status: 429, error: "enough for today" });
  // The others go on, and it can still read and leave.
  assert.strictEqual((await post("scores", { token: token("b"), videos: [video(12)] })).saved, 1);
  for (let i = 0; i < 40; i++) assert.strictEqual((await post("scores", { token: token("b"), videos: [video(12)] })).saved, 1);
  assert.strictEqual((await post("videos", { token: token("e") })).status, 200);
  assert.strictEqual((await post("forget", { token: token("e") })).removed, 2500);
});

test("the admin page only runs its own script, and other sites can't use it", async () => {
  const get = async () => {
    const res = await server.fetch("/admin", { headers: from() });
    return { res, html: await res.text(), csp: res.headers.get("Content-Security-Policy") };
  };
  const one = await get();
  const nonce = /script-src 'nonce-([^']+)'/.exec(one.csp)[1];
  assert.ok(one.html.includes(`<script nonce="${nonce}">`) && !one.html.includes("{{nonce}}"));
  assert.ok(!one.csp.includes("unsafe") && one.csp.includes("frame-ancestors 'none'"));
  assert.notStrictEqual((await get()).csp, one.csp);
  const ask = await server.fetch("/v1/admin/list", { method: "OPTIONS", headers: from() });
  assert.strictEqual(ask.headers.get("Access-Control-Allow-Origin"), null);
  const answer = await server.fetch("/v1/admin/list", { method: "POST", headers: from(), body: JSON.stringify({ code: ADMIN }) });
  assert.strictEqual(answer.headers.get("Access-Control-Allow-Origin"), null);
  await answer.text();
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
