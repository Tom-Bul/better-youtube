const test = require("node:test");
const assert = require("node:assert");
const BYT = require("../extension/src/settings.js");

test("shortsToWatch turns a Short into a normal watch link", () => {
  assert.strictEqual(
    BYT.shortsToWatch("https://www.youtube.com/shorts/abcDEF_12-3"),
    "https://www.youtube.com/watch?v=abcDEF_12-3"
  );
  assert.strictEqual(
    BYT.shortsToWatch("https://www.youtube.com/shorts/abcDEF_12-3/?feature=share"),
    "https://www.youtube.com/watch?v=abcDEF_12-3"
  );
});

test("shortsToWatch ignores other pages", () => {
  assert.strictEqual(BYT.shortsToWatch("https://www.youtube.com/"), null);
  assert.strictEqual(BYT.shortsToWatch("https://www.youtube.com/watch?v=abc123"), null);
  assert.strictEqual(BYT.shortsToWatch("https://www.youtube.com/@someone/shorts"), null);
});

test("withDefaults fills gaps and ignores junk", () => {
  const s = BYT.withDefaults({ comments: true, shorts: "nope", unknown: true });
  assert.strictEqual(s.comments, true);
  assert.strictEqual(s.shorts, true);
  assert.ok(!("unknown" in s));
  assert.strictEqual(BYT.withDefaults({ strictness: "strict" }).strictness, "strict");
  assert.strictEqual(BYT.withDefaults({ strictness: 3 }).strictness, "balanced");
});

test("every feature has a CSS rule", () => {
  const css = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "../extension/src/hide.css"),
    "utf8"
  );
  for (const f of BYT.FEATURES) {
    assert.ok(css.includes(`html.byt-${f.key}`), `no CSS for ${f.key}`);
  }
});
