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
