const test = require("node:test");
const assert = require("node:assert");
const D = require("../extension/src/deeper.js");

const v = (id, title, themes = [], more = {}) => ({ id, title, channel: more.channel || `Channel ${id}`, verdict: { kind: "learn", score: 7, themes, goals: more.goals || ["science"], ...more.verdict } });
// A small library: enough videos that a shared word means something.
const filler = Array.from({ length: 40 }, (_, i) => v(`f${i}`, `Something ${"abcdefghij"[i % 10]}${i} else entirely`, [`subject ${i}`, "education"]));

test("matches share the video's subject, closest first, and say what they share", () => {
  const here = v("here", "How Roman Concrete Outlasts Ours", ["roman concrete", "chemistry"]);
  const list = [
    v("a", "The Chemistry of Roman Concrete", ["roman concrete", "materials"]),
    v("b", "Baking Bread at Home", ["bread"]),
    v("c", "Education Today", ["education", "science"]),
    ...filler,
  ];
  const found = D.matches(here, list, [here, ...list]);
  assert.deepStrictEqual(found.map((m) => m.it.id), ["a"]);
  assert.strictEqual(found[0].on[0], "roman concrete");
});

test("a wide theme alone is no match", () => {
  const here = v("here", "One Thing", ["education", "history"]);
  assert.deepStrictEqual(D.matches(here, [v("a", "Another", ["education", "history"]), ...filler]), []);
});

test("a name both are about is enough, and becomes the heading as the title writes it", () => {
  const here = v("here", "My Thoughts on Velmora", ["film review"], { verdict: { kind: "light", score: 4 } });
  const list = [v("a", "Building the Station of Velmora", ["velmora", "set design"]), v("b", "Velmora and the Ocean of the Mind", ["velmora"]), ...filler];
  const found = D.matches(here, list, [here, ...list]);
  assert.deepStrictEqual(found.map((m) => m.it.id).sort(), ["a", "b"]);
  assert.strictEqual(found[0].same, "Velmora");
});

test("one you raised comes before one that's as close", () => {
  const here = v("here", "Velmora", ["velmora"]);
  const list = [v("a", "Velmora One", ["velmora"]), v("b", "Velmora Two", ["velmora"], { verdict: { user: "up" } }), ...filler];
  assert.strictEqual(D.matches(here, list, [here, ...list])[0].it.id, "b");
});

test("never the video itself, at most three, and nothing without a title", () => {
  const here = v("here", "Velmora", ["velmora"]);
  const list = [here, ...["a", "b", "c", "d"].map((id) => v(id, `Velmora ${id}`, ["velmora"])), v("x", "", ["velmora"]), ...filler];
  const ids = D.matches(here, list).map((m) => m.it.id);
  assert.strictEqual(ids.length, 3);
  assert.ok(!ids.includes("here") && !ids.includes("x"));
  assert.deepStrictEqual(D.matches({ id: "here", verdict: null }, list), []);
});

test("search words: labels, quotes and bullets go, the title and repeats too", () => {
  const read = (text, light) => D.parseSearches(text, "Some Title", light);
  assert.deepStrictEqual(read('deeper: "roman concrete chemistry"\n**story:** Roman engineers.\n- next: Gothic cathedrals'), ["roman concrete chemistry", "Roman engineers", "Gothic cathedrals"]);
  assert.deepStrictEqual(read("some title\nOne\none\nHere are three searches for you to try out:\nTwo"), ["One", "Two"]);
  // Fun videos: the third line (the story) is left out.
  assert.deepStrictEqual(read("Velmora making of\nVelmora set design\nVelmora lore", true), ["Velmora making of", "Velmora set design"]);
  assert.deepStrictEqual(read("how it is made\ncraft of comedy\nstory", true), ["craft of comedy"]);
  assert.deepStrictEqual(read(undefined), []);
});

test("without the AI: two of its own themes, or how a fun one is made", () => {
  assert.deepStrictEqual(D.plainSearch({ title: "X", themes: ["education", "roman concrete", "chemistry"] }), ["roman concrete chemistry"]);
  assert.deepStrictEqual(D.plainSearch({ title: "How the Tide Clock Works", themes: [] }), ["tide clock works"]);
  assert.deepStrictEqual(D.plainSearch({ title: "X", themes: ["velmora", "film review"] }, true), ["making of velmora"]);
  assert.deepStrictEqual(D.plainSearch({ title: "Funny thing", themes: [] }, true), []);
});

test("the request asks for how a fun video's subject is made, and for more on the others", () => {
  const text = (light) => D.buildRequest({ title: "T", channel: "C", themes: ["a", "b"] }, "m", light).messages[0].content;
  assert.match(text(true), /made: how it is made/);
  assert.match(text(false), /deeper: the same subject/);
  assert.match(text(false), /About: a, b/);
});
