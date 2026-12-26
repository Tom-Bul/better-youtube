const test = require("node:test");
const assert = require("node:assert");
const UI = require("../extension/src/ui.js");

test("badge text", () => {
  assert.strictEqual(UI.label({ score: 7 }), "7/10");
  assert.strictEqual(UI.label({ score: 7, quick: "words" }), "worth it?");
  assert.strictEqual(UI.label({ score: 6, quick: "old model" }), "~6");
  assert.strictEqual(UI.label({ score: 5, music: true }), "music");
  assert.strictEqual(UI.label({ score: 1, user: "hide" }), "hidden");
  assert.strictEqual(UI.label({ score: 8, kind: "learn", user: "up" }), "learn · 8");
});

test("a score from the shared list says so", () => {
  const v = { score: 8, kind: "learn", quality: "high", quick: "shared" };
  assert.deepStrictEqual([UI.label(v), UI.markOf(v), UI.band(v)], ["learn · ~8", "shared", "good"]);
  assert.match(UI.tooltip(v), /^Learn \(from others\): From the shared list/);
  assert.ok(!/Scout/.test(UI.tooltip(v)));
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
  assert.match(UI.filteredText({ score: 2 }), /^Filtered · junk \(2\/10\)\n.*\nClick to show$/);
});

test("spots a page left over from an old version", () => {
  assert.ok(UI.isStale("can't reach the extension's background (Could not establish connection. Receiving end does not exist.)"));
  assert.ok(!UI.isStale("Ollama isn't running"));
});

test("fully checked videos get a tick", () => {
  assert.strictEqual(UI.label({ score: 8, deep: true }), "8/10");
  assert.strictEqual(UI.label({ score: 6, kind: "news" }), "news · 6");
  assert.strictEqual(UI.label({ score: 6, kind: "news", fromChannel: true }), "news · 6");
  // The tooltip names only what the check really used.
  assert.match(UI.tooltip({ score: 8, deep: true, page: true, thumbnail: true, model: "m" }), /Scored by Scout, the quick AI, with the video page and thumbnail\./);
  assert.match(UI.tooltip({ score: 8, deep: true, page: false, thumbnail: true, model: "m" }), /Scored by Scout, the quick AI, with the thumbnail\./);
});

test("kinds show as an icon and a word", () => {
  assert.strictEqual(UI.label({ score: 7, kind: "learn" }), "learn · 7");
  assert.strictEqual(UI.label({ score: 7, kind: "make" }), "make · 7");
  assert.strictEqual(UI.label({ score: 8, kind: "think", deep: true }), "think · 8");
  assert.strictEqual(UI.label({ score: 4, kind: "light", quick: "words" }), "fun · ~4");
  // Older kinds still read sensibly if one slips through.
  assert.strictEqual(UI.label({ score: 9, kind: "deep" }), "learn · 9");
  assert.strictEqual(UI.label({ score: 4, kind: "gaming" }), "fun · 4");
  assert.strictEqual(UI.label({ score: 1, quick: "rule", reason: "rage-bait title" }), "junk · ~1");
  assert.strictEqual(UI.band({ score: 5, kind: "news" }), "neutral");
  assert.strictEqual(UI.band({ score: 7, kind: "learn" }), "good");
  assert.match(UI.filteredText({ score: 4, kind: "light" }), /^Filtered · fun \(4\/10\)\n/);
});

test("badge icon follows the kind, hidden and guesses", () => {
  assert.strictEqual(UI.iconOf({ score: 7, kind: "learn" }), "learn");
  assert.strictEqual(UI.iconOf({ score: 1, user: "hide" }), "hidden");
  assert.strictEqual(UI.iconOf({ score: 5, music: true }), "music");
  assert.strictEqual(UI.iconOf({ score: 7, quick: "words" }), "worth");
  assert.strictEqual(UI.iconOf({ score: 5 }), "");
  for (const k of Object.keys(UI.KIND_LOOK)) assert.ok(UI.ICONS[k], k);
});

test("badge colour follows the score", () => {
  assert.strictEqual(UI.tone({ score: 1 }), "hsl(4 50% 34%)");
  assert.strictEqual(UI.tone({ score: 10, kind: "deep" }), "hsl(144 50% 34%)");
  assert.notStrictEqual(UI.tone({ score: 7 }), UI.tone({ score: 9 }));
  assert.strictEqual(UI.tone({ score: 5, music: true }), "#6a4fb3");
});

test("second look shows a tick and what changed", () => {
  assert.strictEqual(UI.label({ score: 8, kind: "learn", refined: "gemma4:12b", fast: "news" }), "learn · 8");
  assert.match(UI.tooltip({ score: 8, kind: "learn", refined: "gemma4:12b", fast: "news", fastScore: 5 }), /by Sage, the deeper AI\. Scout first said news · 5\./);
  assert.doesNotMatch(UI.tooltip({ score: 8, kind: "learn", refined: "m", fast: "learn", fastScore: 8 }), /first said/);
});

test("which AI scored it", () => {
  assert.strictEqual(UI.markOf({ score: 7, kind: "learn" }), "scout");
  assert.strictEqual(UI.markOf({ score: 7, kind: "learn", refined: "big" }), "sage");
  assert.strictEqual(UI.markOf({ score: 7, quick: "words" }), "");
  assert.strictEqual(UI.markOf({ score: 7, fromChannel: true }), "");
});

test("Sage's line in the corner pill", () => {
  assert.strictEqual(UI.sageText({ on: true, phase: "loading" }), "Sage is waking up…");
  assert.strictEqual(UI.sageText({ on: true, phase: "working", left: 12 }), "Sage is double-checking videos · 12 to go");
  assert.strictEqual(UI.sageText({ on: true, phase: "waiting", left: 3, startsInMs: 24100 }), "Sage starts in 25 s · 3 to go");
  assert.strictEqual(UI.sageText({ on: true, phase: "waiting", left: 3 }), "Sage waits for Scout to finish · 3 to go");
  assert.strictEqual(UI.sageText({ on: true, running: true }), "Sage is double-checking videos");
  assert.strictEqual(UI.sageText({ on: false, phase: "working" }), "");
  // Missing or resting: said, unless Sage is off or Ollama itself is away.
  assert.strictEqual(UI.sageText({ on: true, installed: false, problem: null, phase: "waiting", left: 3 }), "Sage isn't downloaded yet");
  assert.strictEqual(UI.sageText({ on: true, installed: false, problem: "offline", phase: "waiting", left: 3 }), "");
  assert.strictEqual(UI.sageText({ on: false, installed: false, phase: "off" }), "");
  assert.strictEqual(UI.sageText({ on: true, installed: true, noRoom: true, phase: "waiting", left: 3 }), "Sage is resting: too little free memory");
});

test("after your − or + the tooltip says who scored it before you", () => {
  const ai = { score: 7, kind: "learn", model: "m" };
  const down = { ...ai, score: 6, user: "down", userScore: 6, ai, aiScore: 7 };
  assert.match(UI.tooltip(down), /^Learn: You lowered this score\.\nScout gave it 7\.\n/);
  assert.strictEqual(UI.markOf(down), "scout");
  const sage = { ...down, ai: { ...ai, refined: "big" } };
  assert.match(UI.tooltip(sage), /Sage gave it 7\./);
  assert.strictEqual(UI.markOf(sage), "sage");
  // Known only from the shared list: neither AI has seen it.
  const shared = { score: 7, kind: "learn", user: "down", userScore: 7, ai: null };
  assert.doesNotMatch(UI.tooltip(shared), /Scout|Sage/);
  assert.strictEqual(UI.markOf(shared), "");
});
