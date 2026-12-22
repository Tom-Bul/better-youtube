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
