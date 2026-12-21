const test = require("node:test");
const assert = require("node:assert");
const UI = require("../extension/src/ui.js");

test("badge text", () => {
  assert.strictEqual(UI.label({ score: 7 }), "7/10");
  assert.strictEqual(UI.label({ score: 7, quick: "words" }), "~7");
  assert.strictEqual(UI.label({ score: 5, music: true }), "🎵");
  assert.strictEqual(UI.label({ score: 2, user: "good" }), "👍 kept");
});

test("colour bands", () => {
  assert.strictEqual(UI.band({ score: 8 }), "good");
  assert.strictEqual(UI.band({ score: 4 }), "neutral");
  assert.strictEqual(UI.band({ score: 3 }), "junk");
  assert.strictEqual(UI.band({ score: 5, music: true }), "music");
  assert.strictEqual(UI.band({ score: 9, user: "junk" }), "junk");
});

test("reasons read as sentences", () => {
  assert.strictEqual(UI.why({ score: 1, quick: "rule", reason: "rage-bait title" }), "Rage-bait title.");
  assert.strictEqual(UI.why({ score: 1, rule: "under a minute" }), "Under a minute.");
  assert.match(UI.why({ score: 8, fromChannel: true }), /channel/);
  assert.match(UI.filteredText({ score: 2 }), /^Filtered · 2\/10\n.*\nClick to show$/);
});

test("spots a page left over from an old version", () => {
  assert.ok(UI.isStale("can't reach the extension's background (Could not establish connection. Receiving end does not exist.)"));
  assert.ok(!UI.isStale("Ollama isn't running"));
});

test("fully checked videos get a tick", () => {
  assert.strictEqual(UI.label({ score: 8, deep: true }), "8/10 ✓");
  assert.match(UI.tooltip({ score: 8, deep: true }), /Checked in full/);
});
