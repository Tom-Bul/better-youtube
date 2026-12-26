const test = require("node:test");
const assert = require("node:assert");
const L = require("../extension/src/library.js");

test("views and ages are read from card text", () => {
  assert.strictEqual(L.parseViews("1.2M views, 3 days ago"), 1200000);
  assert.strictEqual(L.parseViews("12,345 views"), 12345);
  assert.strictEqual(L.parseViews("954K views"), 954000);
  assert.strictEqual(L.parseViews("No views"), 0);
  assert.strictEqual(L.parseViews("Streamed live"), null);
  assert.strictEqual(L.parseAge("Streamed 2 weeks ago").ms, 2 * 6.048e8);
  assert.strictEqual(L.parseAge("8 months ago").ms, 8 * 2.592e9);
  assert.strictEqual(L.parseAge("1 year ago").ms, 3.1536e10);
  assert.strictEqual(L.parseAge("New"), null);
});

test("where a card was seen comes from the page", () => {
  assert.strictEqual(L.whereFromPath("/"), "home");
  assert.strictEqual(L.whereFromPath("/watch"), "sidebar");
  assert.strictEqual(L.whereFromPath("/results"), "search");
  assert.strictEqual(L.whereFromPath("/@veritasium/videos"), "channel");
  assert.strictEqual(L.whereFromPath("/feed/subscriptions"), "subs");
});

test("watch records count play time per day and mark done and abandoned", () => {
  let w = L.mergeWatch(null, { id: "a", opened: true, pos: 30, duration: 600, played: 30 }, Date.UTC(2026, 11, 21));
  assert.strictEqual(w.opens, 1);
  assert.ok(L.isAbandoned(w));
  w = L.mergeWatch(w, { id: "a", pos: 560, played: 400 }, Date.UTC(2026, 11, 22));
  assert.ok(L.isWatched(w));
  assert.ok(!L.isAbandoned(w));
  assert.deepStrictEqual(w.days, { "2026-12-21": 30, "2026-12-22": 400 });
  assert.strictEqual(w.maxPos, 560);
});

test("only public places count as shown", () => {
  // A pretend card: what it sits in, and what's on it.
  const card = ({ inside = [], page = null, on = [] }) => ({
    closest: (sel) => {
      if (sel === "ytd-browse") return page && { getAttribute: () => page };
      return sel.split(", ").some((s) => inside.includes(s)) ? {} : null;
    },
    querySelector: (sel) => (sel.split(", ").some((s) => on.includes(s)) ? {} : null),
  });
  const watch = { inside: ["ytd-watch-flexy"] };
  assert.strictEqual(L.publicPlace(card({ page: "home" }), "/"), "home");
  assert.strictEqual(L.publicPlace(card({ page: "subscriptions" }), "/feed/subscriptions"), "subs");
  assert.strictEqual(L.publicPlace(card({ page: "channels" }), "/@someone/videos"), "channel");
  assert.strictEqual(L.publicPlace(card(watch), "/watch"), "sidebar");
  // History, playlists, search, and pages it doesn't know.
  for (const p of ["/feed/history", "/playlist", "/feed/you", "/results", "/feed/library"]) {
    assert.strictEqual(L.publicPlace(card({ page: "home" }), p), null, p);
  }
  // YouTube changed the address before the page: still the history page.
  assert.strictEqual(L.publicPlace(card({ page: "history" }), "/"), null);
  assert.strictEqual(L.publicPlace(card({ page: "history" }), "/watch"), null);
  assert.strictEqual(L.publicPlace(card({ page: "home", inside: ["[hidden]"] }), "/"), null);
  assert.strictEqual(L.publicPlace(card({ inside: ["ytd-watch-flexy", "ytd-playlist-panel-renderer"] }), "/watch"), null);
  assert.strictEqual(L.publicPlace(card({ page: "home", on: ["ytd-thumbnail-overlay-resume-playback-renderer"] }), "/"), null);

  const once = L.mergeSeen(null, { id: "a", title: "A", shownOn: "home" }, "home", 1);
  assert.deepStrictEqual(L.mergeSeen(once, { id: "a", shownOn: null }, "other", 2).shown, { home: 1 });
  assert.strictEqual(L.mergeSeen(null, { id: "b", title: "B" }, "home", 1).shown, undefined);
});

test("the upload time stays as exact as the best reading of it", () => {
  const H = 3600e3;
  const up = 1e12;
  const seen = (rec, hours, meta) => L.mergeSeen(rec, { id: "a", title: "A", meta }, "home", up + hours * H);
  let rec = seen(null, 5.5, "5 hours ago");
  assert.strictEqual(rec.uploadedAt, up + 0.5 * H);
  rec = seen(rec, 47, "1 day ago"); // alone it would say 23 hours too late
  assert.strictEqual(rec.uploadedAt, up + 0.5 * H);
  assert.strictEqual(rec.ageText, "1 day ago");
  rec = seen(rec, 48.1, "2 days ago"); // closer still
  assert.strictEqual(rec.uploadedAt, up + 0.1 * H);
  // The first reading was wrong: the new one can't be true together with it.
  rec = seen(seen(null, 0, "3 years ago"), 1, "2 hours ago");
  assert.strictEqual(rec.uploadedAt, up - H);
});

test("shown to you means recommended: search and channel pages don't count", () => {
  const see = (rec, where, t) => L.mergeSeen(rec, { id: "a", title: "A" }, where, t);
  assert.strictEqual(L.lastShown(see(null, "search", 1)), null);
  let rec = see(see(null, "home", 1), "search", 5);
  assert.deepStrictEqual([L.lastShown(rec), rec.lastSeen], [1, 5]);
  rec = see(rec, "sidebar", 9);
  assert.strictEqual(L.lastShown(rec), 9);
  // A record from before lastShown existed keeps its time when found again.
  const old = { id: "a", title: "A", seenCount: 1, where: { home: 1 }, lastWhere: "home", lastSeen: 3 };
  assert.strictEqual(L.lastShown(old), 3);
  assert.strictEqual(L.lastShown(see(old, "search", 7)), 3);
  assert.strictEqual(L.lastShown({ ...old, lastWhere: "channel" }), null);
});

test("a goal counts its good videos: 6 and up or raised by you, never music, junk or hidden", () => {
  const good = (v) => L.isGood({ kind: "learn", score: 7, ...v });
  assert.ok(good() && good({ score: 6 }) && good({ score: 5, user: "up" }) && good({ score: 8, user: "down" }));
  for (const v of [{ score: 5 }, { kind: "music" }, { music: true }, { kind: "junk" }, { user: "hide" }, { score: 5, user: "down" }]) assert.ok(!good(v), JSON.stringify(v));
  assert.ok(!L.isGood(null));
  const item = (id, v) => ({ id, verdict: { kind: "learn", score: 7, goals: ["history"], themes: ["rome"], ...v } });
  const [history] = L.rankThemes([item("a"), item("b", { score: 8, user: "down" }), item("c", { score: 4 }), item("d", { user: "hide" })]);
  assert.strictEqual(history.videos, 2);
});

test("videos on suicide and the like are never offered by Sprout itself", () => {
  const it = (title, ...themes) => ({ title, verdict: { score: 9, kind: "think", themes } });
  for (const v of [it("The Philosophy of Suicide"), it("A lecture on death", "suicide", "ethics"), it("Self-harm, explained"), it("Living with anorexia"), it("Samobójstwo w filozofii"), it("Why she took her own life"), it("She takes her own life in act three"), it("Anoreksja: moja historia")]) assert.ok(L.tender(v), v.title);
  for (const v of [it("The meaning of life"), it("How to change your life", "habits"), it("Why we die"), it("Taking notes for life"), it("The book that took years of his life"), it("Take your life to the next level"), it("Taking control of your life"), { title: "No verdict yet" }, it("")]) assert.ok(!L.tender(v), v.title);
});

test("a library too big for the page keeps music, what's yours and the latest, not only the best-scored", () => {
  const items = [];
  const add = (n, name, more) => {
    for (let i = 0; i < n; i++) items.push({ id: `${name}${i}`, lastSeen: 1000 - i, ...more(i) });
  };
  add(600, "good", (i) => ({ verdict: { kind: "learn", score: 6 + (i % 3) } }));
  add(300, "music", () => ({ verdict: { kind: "music", music: true, score: 5 } }));
  add(400, "fun", (i) => ({ verdict: { kind: "light", score: 4 }, ...(i === 399 ? { watch: { opens: 1 } } : {}) }));
  const count = (list) => ["good", "music", "fun"].map((name) => list.filter((i) => i.id.startsWith(name)).length);
  const some = L.query(items, { limit: 500, fair: true });
  assert.strictEqual(some.total, 1300);
  assert.deepStrictEqual(count(some.items), [300, 100, 100]);
  const has = (id) => some.items.some((i) => i.id === id);
  assert.deepStrictEqual(["good2", "good0", "music0", "music299", "fun0", "fun399", "fun398"].map(has), [true, false, true, false, true, true, false]);
  assert.deepStrictEqual(some.items.map((i) => i.verdict.music ? -1 : i.verdict.score), [...some.items].map((i) => i.verdict.music ? -1 : i.verdict.score).sort((a, b) => b - a));
  // What one part doesn't need goes to the others.
  assert.deepStrictEqual(count(L.query(items, { limit: 1200, fair: true }).items), [600, 300, 300]);
  assert.deepStrictEqual(count(L.query(items.slice(0, 700), { limit: 650, fair: true }).items), [550, 100, 0]);
  assert.strictEqual(L.query(items, { limit: 2000, fair: true }).items.length, 1300);
});

test("only videos that may go count for the limit, the ones seen longest ago first", () => {
  const items = [
    { id: "good", lastSeen: 1, verdict: { kind: "learn", score: 7 } },
    { id: "mine", lastSeen: 2, verdict: { kind: "junk", score: 1, user: "down" } },
    { id: "opened", lastSeen: 3, verdict: null, watch: { opens: 1 } },
    { id: "b", lastSeen: 5, verdict: { kind: "learn", score: 4 } },
    { id: "a", lastSeen: 4, verdict: null },
    { id: "c", lastSeen: 6, verdict: { kind: "junk", score: 1 } },
  ];
  assert.deepStrictEqual(L.overLimit(items, 2).map((i) => i.id), ["a"]);
  assert.deepStrictEqual(L.overLimit(items, 3), []);
});

test("a search goes through title and channel, before the limit", () => {
  const items = Array.from({ length: 50 }, (_, i) => ({ id: `v${i}`, title: `Video ${i}`, channel: i === 49 ? "Stone Bridges" : "Other", verdict: { kind: "learn", score: i === 49 ? 1 : 8 } }));
  assert.deepStrictEqual(L.query(items, { search: "stone b", limit: 5 }).items.map((i) => i.id), ["v49"]);
  assert.strictEqual(L.query(items, { search: "video 4", limit: 5 }).total, 11);
});

test("a channel's page is known by the page the card is in", () => {
  const card = (subtype) => ({ closest: () => (subtype ? { getAttribute: () => subtype } : null) });
  assert.ok(L.onChannelPage(card("channels"), "/@someone/videos"));
  assert.ok(!L.onChannelPage(card("home"), "/@someone")); // kept by YouTube, hidden, behind the channel
  for (const p of ["/@someone", "/channel/UC1/videos", "/c/someone", "/user/someone"]) assert.ok(L.onChannelPage(card(), p), p);
  for (const p of ["/", "/watch", "/results", "/feed/subscriptions"]) assert.ok(!L.onChannelPage(card(), p), p);
});
