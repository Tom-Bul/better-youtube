const test = require("node:test");
const assert = require("node:assert");
const F = require("../extension/src/filter.js");

const videos = [
  { id: "aaa111", title: "How index funds work", channel: "Ben Felix" },
  { id: "bbb222", title: "I TROLLED MY FRIENDS FOR 24 HOURS 😂😂", channel: "Prank Bros" },
];

test("buildRequest lists every video and turns thinking off", () => {
  const req = F.buildRequest(videos, "qwen3.5:4b");
  assert.strictEqual(req.model, "qwen3.5:4b");
  assert.strictEqual(req.think, false);
  assert.strictEqual(req.stream, false);
  assert.match(req.messages[1].content, /0\. "How index funds work" by Ben Felix/);
  assert.match(req.messages[1].content, /1\. "I TROLLED/);
});

test("parseResponse maps scores back to video ids in order", () => {
  const body = { message: { content: JSON.stringify({ scores: [8, 1, 3] }) } };
  assert.deepStrictEqual(F.parseResponse(videos, body), {
    aaa111: { score: 8 },
    bbb222: { score: 1 },
  });
});

test("parseResponse survives junk", () => {
  assert.deepStrictEqual(F.parseResponse(videos, {}), {});
  assert.deepStrictEqual(F.parseResponse(videos, { message: { content: "nope" } }), {});
  const wrapped = { message: { content: 'Sure! {"scores":[15,"x"]}' } };
  assert.deepStrictEqual(F.parseResponse(videos, wrapped), { aaa111: { score: 10 } });
});

test("the answer schema asks for exactly one score per video", () => {
  const req = F.buildRequest(videos);
  assert.strictEqual(req.format.properties.scores.minItems, 2);
  assert.strictEqual(req.format.properties.scores.maxItems, 2);
});

test("shouldHide follows the strictness threshold", () => {
  assert.strictEqual(F.shouldHide({ score: 1 }, "lenient"), true);
  assert.strictEqual(F.shouldHide({ score: 3 }, "lenient"), false);
  assert.strictEqual(F.shouldHide({ score: 3 }, "balanced"), true);
  assert.strictEqual(F.shouldHide({ score: 5 }, "strict"), true);
  assert.strictEqual(F.shouldHide({ score: 6 }, "strict"), false);
  assert.strictEqual(F.shouldHide(undefined, "strict"), false);
});
