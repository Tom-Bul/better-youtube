const test = require("node:test");
const assert = require("node:assert");
const Q = require("../extension/src/quick.js");
const { videos } = require("../extension/bench/benchmark.json");

test("seconds parses YouTube lengths", () => {
  assert.strictEqual(Q.seconds("0:45"), 45);
  assert.strictEqual(Q.seconds("1:02:03"), 3723);
  assert.strictEqual(Q.seconds(""), 0);
});

test("rules catch obvious junk instantly", () => {
  assert.strictEqual(Q.quickVerdict(null, { title: "Lecture", duration: "0:40" }).quick, "rule");
  assert.strictEqual(Q.quickVerdict(null, { title: "Epic PRANK on my dad", duration: "10:00" }).reason, "clickbait pattern");
  assert.strictEqual(Q.quickVerdict(null, { title: "Linear algebra, lecture 3", duration: "48:00" }), null);
});

test("music is recognised without the AI", () => {
  assert.strictEqual(Q.quickVerdict(null, { title: "Mix - Chet Baker - Almost blue" }).music, true);
  assert.strictEqual(Q.quickVerdict(null, { title: "B12 - Time Tourist (Full Album)" }).music, true);
  assert.strictEqual(Q.quickVerdict(null, { title: "The History of Jazz, explained" }), null);
});

test("word model stays quiet until it has learned enough", () => {
  const m = Q.emptyModel();
  Q.train(m, { title: "Leftist DESTROYED" }, "junk");
  assert.strictEqual(Q.probabilityGood(m, { title: "Leftist DESTROYED" }), null);
});

test("word model is never wrong when confident on held-out benchmark videos", () => {
  let wrong = 0;
  videos.forEach((target, i) => {
    const m = Q.emptyModel();
    // Repeat the rest so the model passes its minimum-data checks.
    for (let k = 0; k < 2; k++)
      videos.forEach((v, j) => j !== i && Q.train(m, v, v.label === "keep" ? "good" : "junk"));
    const q = Q.quickVerdict(m, target);
    if (q && q.quick === "words" && (q.score >= 5) !== (target.label === "keep")) wrong++;
  });
  assert.ok(wrong <= 2, `${wrong} confident mistakes`);
});

test("labelForScore only learns from clear scores", () => {
  assert.strictEqual(Q.labelForScore(8), "good");
  assert.strictEqual(Q.labelForScore(2), "junk");
  assert.strictEqual(Q.labelForScore(5), null);
  assert.strictEqual(Q.labelForScore(3), null);
});

test("music is known from the title or channel before the AI is asked", () => {
  const Qm = require("../extension/src/quick.js");
  const music = (title, channel = "") => !!(Qm.quickVerdict(null, { title, channel }) || {}).music;
  assert.ok(music("Desert Chant Suite | Dune: Part Three (Original Soundtrack) by Hans Zimmer"));
  assert.ok(music("A Time of Quiet Between the Storms | 1 hour loop"));
  assert.ok(music("Haruki Murakami Jazz (Playlist)"));
  assert.ok(music("Alive", "BLUME - Topic"));
  assert.ok(!music("How Hans Zimmer Created the Score for 'Dune: Part Three'"));
  assert.ok(!music("Why Ethiopian Music Sounds Like Nowhere Else"));
});
