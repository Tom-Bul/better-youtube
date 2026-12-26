const test = require("node:test");
const assert = require("node:assert");
const O = require("../extension/src/other.js");

const say = (content, logprobs) => ({ message: { content }, logprobs });
// Answers each question in turn, and keeps what was asked.
const sage = (...answers) => {
  const put = async (q) => {
    put.asked.push(q.body("m"));
    const a = answers.shift();
    return q.read(typeof a === "string" ? say(a) : a);
  };
  put.asked = [];
  return put;
};
const VIDEO = { id: "v", title: "Tea Is Better Than Coffee", channel: "Kettle", themes: ["tea"] };
const OPPOSITE = "**question:** Is tea better?\nvideo says: yes\nother side: \"No, coffee wakes you up.\"\ntitle: Why Coffee Wins";

test("the other side: the question, the view, and what to search for", async () => {
  const put = sage("Yes", OPPOSITE, "Yes", '"Coffee is better: than tea."\nHope this helps', "Yes");
  assert.deepStrictEqual(await O.write(VIDEO, put), { question: "Is tea better?", view: "No, coffee wakes you up.", searches: ["Coffee is better than tea", "Why Coffee Wins"] });
  // The search is written without the video's title, or it would be copied.
  assert.ok(!put.asked[3].messages[0].content.includes(VIDEO.title));
  assert.ok(put.asked.every((b) => b.options.num_ctx === 4096 && b.think === false));
});

test("the second search is left out when it's the video's own title or on its side", async () => {
  assert.strictEqual((await O.write(VIDEO, sage("Yes", OPPOSITE.replace("Why Coffee Wins", "Tea is better than coffee!"), "Yes", "Coffee beats tea"))).searches.length, 1);
  assert.strictEqual((await O.write(VIDEO, sage("Yes", OPPOSITE, "Yes", "Coffee beats tea", "No"))).searches.length, 1);
});

test("how sure a yes is comes from the model's own odds, when it gives them", () => {
  const odds = (yes, no) => say("No", [{ token: "No", top_logprobs: [{ token: "No", logprob: Math.log(no) }, { token: " yes", logprob: Math.log(yes) }] }]);
  assert.ok(Math.abs(O.sure(odds(0.3, 0.7)) - 0.3) < 1e-9);
  assert.deepStrictEqual([O.sure(say("Yes.")), O.sure(say("No")), O.sure({})], [1, 0, 0]);
});

test("no other side: not an opinion, no answer in the right form, not a decent view, a subject on the list", async () => {
  for (const answers of [["No"], ["Yes", "no"], ["Yes", OPPOSITE, "No"], ["Yes", OPPOSITE, "Yes", "???"], ["Yes", OPPOSITE.replace("coffee wakes", "vaccines wake")], ["Yes", OPPOSITE, "Yes", "refugees and coffee"]]) {
    assert.strictEqual(await O.write(VIDEO, sage(...answers)), null, answers.join(" / "));
  }
});

test("subjects that never get another side, in English and Polish", () => {
  const think = { kind: "think" };
  const may = (title, themes = ["x"]) => O.mayAsk({ title, themes }, think);
  for (const t of ["Why Slavery Was Wrong", "The Holocaust Explained", "Women's Rights Are Human Rights", "Autism Is Not a Disease", "Russia's Invasion Must End", "The Earth Is Not Flat", "Aborcja w Polsce", "Szczepionki działają", "Żydzi w Polsce", "Samobójstwo", "Assisted Dying Is Right", "Stop Bullying"]) {
    assert.ok(!may(t), t);
  }
  assert.ok(!may("What They Did", ["ethnic cleansing"]));
  // Not caught by a word that only looks like one.
  for (const t of ["Tea Is Better Than Coffee", "Free Will Does Not Exist", "The Drapes Are Ugly", "Mars Colonization Is Not Worth It", "Trains Beat Planes", "Praca zdalna jest lepsza"]) assert.ok(may(t), t);
  // Another alphabet: only when themes say what it's about.
  assert.ok(!may("Почему чай лучше", []));
  assert.ok(may("Почему чай лучше", ["tea"]));
  assert.ok(may("Tea Is Better 🍵 — Really…", []));
  for (const kind of ["light", "music", "junk", undefined]) assert.ok(!O.mayAsk({ title: "Tea Is Better" }, { kind }));
  assert.ok(!O.mayAsk({ title: "Tea Is Better" }, null));
});

test("results: Sage points at up to three, each one checked again", async () => {
  const side = { question: "Is tea better?", view: "No, coffee." };
  const results = Array.from({ length: 25 }, (_, i) => ({ id: `i${i + 1}`, title: `Result ${i + 1}`, channel: "C", duration: "9:00" }));
  const put = sage("[12, 3, 12]", "Yes", "No");
  assert.deepStrictEqual(await O.pick(side, results, put), ["i12"]);
  assert.match(put.asked[0].messages[0].content, /18\. Result 18/);
  assert.ok(!/19\. Result/.test(put.asked[0].messages[0].content));
  assert.deepStrictEqual(await O.pick(side, results, sage("[0]")), []);
  assert.deepStrictEqual(await O.pick(side, [], sage()), []);
});

test("an empty answer isn't a no, and only a whole record is shown", async () => {
  for (const answers of [[""], ["Yes", " "], ["Yes", OPPOSITE, "Yes", ""]]) await assert.rejects(O.write(VIDEO, sage(...answers)), /empty answer/);
  assert.ok(O.whole({ question: "Is tea better?", view: "No.", searches: ["coffee"] }));
  for (const side of [null, undefined, "text", { view: "No." }, { question: "Is tea better?", view: "No.", searches: [] }, { question: null, view: null, searches: ["a"] }]) assert.ok(!O.whole(side));
});
