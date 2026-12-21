const test = require("node:test");
const assert = require("node:assert");
const F = require("../extension/src/filter.js");

const videos = [
  { id: "aaa111", title: "How index funds work", channel: "Ben Felix" },
  { id: "bbb222", title: "I TROLLED MY FRIENDS FOR 24 HOURS 😂😂", channel: "Prank Bros" },
];

test("buildRequest lists every video and turns thinking off", () => {
  const req = F.buildRequest(videos, "gemma3:4b");
  assert.strictEqual(req.model, "gemma3:4b");
  assert.strictEqual(req.think, false);
  assert.strictEqual(req.stream, false);
  assert.match(req.messages[1].content, /v0: "How index funds work" \(Ben Felix\)/);
  assert.match(req.messages[1].content, /v1: "I TROLLED/);
});

test("parseResponse maps scores back to video ids by key", () => {
  const body = { message: { content: JSON.stringify({ v1: 1, v0: 8, v7: 3 }) } };
  assert.deepStrictEqual(F.parseResponse(videos, body), {
    aaa111: { score: 8 },
    bbb222: { score: 1 },
  });
});

test("parseResponse survives junk and missing keys", () => {
  assert.deepStrictEqual(F.parseResponse(videos, {}), {});
  assert.deepStrictEqual(F.parseResponse(videos, { message: { content: "nope" } }), {});
  const wrapped = { message: { content: 'Sure! {"v0": 15, "v1": "x"}' } };
  assert.deepStrictEqual(F.parseResponse(videos, wrapped), { aaa111: { score: 10 } });
  const list = { message: { content: '{"scores": [2, 9]}' } };
  assert.deepStrictEqual(F.parseResponse(videos, list), { aaa111: { score: 2 }, bbb222: { score: 9 } });
});

test("the answer schema asks for one score per video id", () => {
  assert.deepStrictEqual(F.buildRequest(videos).format.required, ["v0", "v1"]);
});

test("parseResponse reads pairs out of messy answers", () => {
  const fenced = { message: { content: '```json\n{"v0": 7,\n "v1": 2\n```' } };
  assert.deepStrictEqual(F.parseResponse(videos, fenced), { aaa111: { score: 7 }, bbb222: { score: 2 } });
});

test("shouldHide follows the strictness threshold", () => {
  assert.strictEqual(F.shouldHide({ score: 1 }, "lenient"), true);
  assert.strictEqual(F.shouldHide({ score: 3 }, "lenient"), false);
  assert.strictEqual(F.shouldHide({ score: 3 }, "balanced"), true);
  assert.strictEqual(F.shouldHide({ score: 5 }, "strict"), true);
  assert.strictEqual(F.shouldHide({ score: 6 }, "strict"), false);
  assert.strictEqual(F.shouldHide(undefined, "strict"), false);
});
