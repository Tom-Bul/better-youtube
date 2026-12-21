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

test("parseResponse maps scores back to video ids", () => {
  const body = {
    message: {
      content: JSON.stringify({
        verdicts: [
          { i: 0, score: 8, reason: "explains investing" },
          { i: 1, score: 1, reason: "prank clickbait" },
          { i: 7, score: 3, reason: "no such video" },
        ],
      }),
    },
  };
  const out = F.parseResponse(videos, body);
  assert.deepStrictEqual(out, {
    aaa111: { score: 8, reason: "explains investing" },
    bbb222: { score: 1, reason: "prank clickbait" },
  });
});

test("parseResponse survives junk", () => {
  assert.deepStrictEqual(F.parseResponse(videos, {}), {});
  assert.deepStrictEqual(F.parseResponse(videos, { message: { content: "nope" } }), {});
  const wrapped = { message: { content: 'Sure! {"verdicts":[{"i":0,"score":15,"reason":"x"}]}' } };
  assert.strictEqual(F.parseResponse(videos, wrapped).aaa111.score, 10);
});

test("shouldHide follows the strictness threshold", () => {
  assert.strictEqual(F.shouldHide({ score: 1 }, "lenient"), true);
  assert.strictEqual(F.shouldHide({ score: 3 }, "lenient"), false);
  assert.strictEqual(F.shouldHide({ score: 3 }, "balanced"), true);
  assert.strictEqual(F.shouldHide({ score: 5 }, "strict"), true);
  assert.strictEqual(F.shouldHide({ score: 6 }, "strict"), false);
  assert.strictEqual(F.shouldHide(undefined, "strict"), false);
});
