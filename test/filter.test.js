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
  const wrapped = { message: { content: 'Sure! {"v0": "learn", "v1": "nonsense"}' } };
  assert.deepStrictEqual(F.parseResponse(videos, wrapped), { aaa111: { score: 7, kind: "learn", quality: "mid" } });
  const numbers = { message: { content: '{"v0": 15, "v1": 2}' } };
  assert.deepStrictEqual(F.parseResponse(videos, numbers), { aaa111: { score: 10 }, bbb222: { score: 2 } });
});

test("the answer schema asks for one kind and one goal per video id", () => {
  assert.deepStrictEqual(F.buildRequest(videos, undefined, [], { json: true }).format.required, ["v0", "g0", "v1", "g1"]);
});

test("goals are read per video, and unknown ones are dropped", () => {
  const out = F.parseResponse(videos, { message: { content: '{"v0":"learn:mid","g0":"history","v1":"light:low","g1":"cats"}' } });
  assert.deepStrictEqual(out.aaa111.goals, ["history"]);
  assert.strictEqual(out.bbb222.goals, undefined);
});

test("parseResponse reads pairs out of messy answers", () => {
  const fenced = { message: { content: '```json\n{"v0": "deep:high",\n "v1": "junk:low"\n```' } };
  assert.deepStrictEqual(F.parseResponse(videos, fenced), {
    aaa111: { score: 8, kind: "learn", quality: "high" }, // "deep" from an older prompt reads as learn
    bbb222: { score: 0, kind: "junk", quality: "low" },
  });
});

test("shouldHide follows the strictness threshold", () => {
  assert.strictEqual(F.shouldHide({ score: 1 }, "lenient"), true);
  assert.strictEqual(F.shouldHide({ score: 3 }, "lenient"), false);
  assert.strictEqual(F.shouldHide({ score: 3 }, "balanced"), true);
  assert.strictEqual(F.shouldHide({ score: 5 }, "strict"), true);
  assert.strictEqual(F.shouldHide({ score: 6 }, "strict"), false);
  assert.strictEqual(F.shouldHide(undefined, "strict"), false);
});

test("summarizeBenchmark counts caught junk, kept videos and misses", () => {
  const bench = [
    { title: "a", label: "junk", target: 1 },
    { title: "b", label: "junk", target: 1 },
    { title: "c", label: "keep", target: 7 },
    { title: "d", label: "keep", target: 5 },
  ];
  const s = F.summarizeBenchmark(bench, { 0: 1, 1: 6, 2: 8 }, "balanced");
  assert.strictEqual(s.junkCaught, 50);
  assert.strictEqual(s.keepKept, 50);
  assert.strictEqual(s.accuracy, 50);
  assert.strictEqual(s.unanswered, 1);
  assert.strictEqual(s.averageError, 2);
  assert.deepStrictEqual(
    s.misses.map((m) => m.title),
    ["b", "d"]
  );
});

test("benchmark file is well formed", () => {
  const bench = require("../extension/bench/benchmark.json");
  assert.ok(bench.videos.length >= 50);
  for (const v of bench.videos) {
    assert.ok(v.title && ["junk", "keep"].includes(v.label), v.title);
    assert.ok(v.target >= 0 && v.target <= 10, v.title);
  }
});

test("buildRequest includes length, views and description when known", () => {
  const req = F.buildRequest([
    { id: "a", title: "Lecture 1", channel: "MIT", duration: "1:12:03", meta: "2M views, 3y ago", description: "Intro to algorithms" },
  ]);
  assert.match(req.messages[1].content, /v0: "Lecture 1" \(MIT\) \[length 1:12:03, 2M views, 3y ago\] - Intro to algorithms/);
});

test("buildRequest adds the viewer's corrections to the prompt", () => {
  const req = F.buildRequest(videos, "m", [
    { title: "Chess endgames explained", channel: "X", vote: "good" },
    { title: "Funny fails", channel: "Y", vote: "junk" },
  ]);
  assert.match(req.messages[0].content, /"Chess endgames explained" \(X\): worth keeping/);
  assert.match(req.messages[0].content, /"Funny fails" \(Y\): junk/);
  assert.doesNotMatch(F.buildRequest(videos).messages[0].content, /viewer's own verdicts/);
});

test("kinds and strictness: Growth only keeps just learning and deep dives", () => {
  const F = require("../extension/src/filter.js");
  const ids = ["junk", "light", "gaming", "news", "learn", "deep", "music"];
  const videos = ids.map((id) => ({ id }));
  const out = F.parseResponse(videos, { message: { content: JSON.stringify(Object.fromEntries(ids.map((k, i) => [`v${i}`, k]))) } });
  const hidden = (level) => ids.filter((id) => F.shouldHide(out[id], level));
  assert.deepStrictEqual(hidden("lenient"), ["junk"]);
  assert.deepStrictEqual(hidden("balanced"), ["junk"]);
  assert.deepStrictEqual(hidden("strict"), ["junk", "light", "gaming", "news", "music"]);
  assert.strictEqual(F.shouldHide({ ...out.music, user: "good" }, "strict"), false);
});

test("parseWatchPage reads description, category and tags", () => {
  const F = require("../extension/src/filter.js");
  const html =
    'var ytInitialPlayerResponse = {"videoDetails":{"videoId":"x","keywords":["math","proof \\"ok\\""],' +
    '"shortDescription":"Line one\\nWe prove \\"it\\" works.","isLive":false},' +
    '"microformat":{"playerMicroformatRenderer":{"category":"Education"}}};';
  const d = F.parseWatchPage(html);
  assert.strictEqual(d.category, "Education");
  assert.strictEqual(d.description, 'Line one\nWe prove "it" works.');
  assert.deepStrictEqual(d.tags, ["math", 'proof "ok"']);
  assert.deepStrictEqual(F.parseWatchPage("<html></html>"), { description: "", category: "", tags: [], captionUrl: "" });
});

test("parseWatchPage picks English manual captions over auto ones", () => {
  const F = require("../extension/src/filter.js");
  const html =
    'x {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[' +
    '{"baseUrl":"https://www.youtube.com/api/timedtext?v=x\\u0026lang=en\\u0026kind=asr","languageCode":"en","kind":"asr"},' +
    '{"baseUrl":"https://www.youtube.com/api/timedtext?v=x\\u0026lang=pl","languageCode":"pl"},' +
    '{"baseUrl":"https://www.youtube.com/api/timedtext?v=x\\u0026lang=en","languageCode":"en","name":{"simpleText":"English [x]"}}' +
    '],"audioTracks":[]}}}';
  assert.strictEqual(F.parseWatchPage(html).captionUrl, "https://www.youtube.com/api/timedtext?v=x&lang=en");
  assert.strictEqual(
    F.parseTranscript({ events: [{ segs: [{ utf8: "Hello " }, { utf8: "world" }] }, {}, { segs: [{ utf8: "\nagain" }] }] }),
    "Hello world again"
  );
});

test("deep requests carry the thumbnail and transcript", () => {
  const F = require("../extension/src/filter.js");
  const req = F.buildRequest([{ id: "a", title: "T", channel: "C", transcript: "In this lecture" }], "m", [], {
    deep: true,
    images: ["AAAA"],
  });
  assert.deepStrictEqual(req.messages[1].images, ["AAAA"]);
  assert.match(req.messages[1].content, /Transcript start: In this lecture/);
  assert.match(req.messages[0].content, /full check of one video/);
  assert.strictEqual(F.buildRequest([{ id: "a", title: "T" }], "m").messages[1].images, undefined);
});

test("switching models back makes old scores final again", () => {
  const saved = { score: 7, kind: "learn", model: "a" };
  const switched = F.forModel(saved, "b");
  assert.strictEqual(switched.quick, F.OLD_MODEL);
  assert.deepStrictEqual(F.forModel(switched, "a"), saved);
});

test("benchmark summary reports kind accuracy per expected kind", () => {
  const F = require("../extension/src/filter.js");
  const vids = [
    { title: "a", label: "junk", target: 1, kind: "junk" },
    { title: "b", label: "keep", target: 7, kind: "learn" },
    { title: "c", label: "keep", target: 5, kind: "music" },
  ];
  const s = F.summarizeBenchmark(vids, { 0: 1, 1: 4, 2: 5 }, "balanced", { 0: "junk", 1: "gaming", 2: "music" });
  assert.strictEqual(s.accuracy, 100);
  assert.strictEqual(s.kindAccuracy, 67);
  assert.deepStrictEqual(s.byKind.learn, { right: 0, total: 1, pct: 0 });
  assert.deepStrictEqual(s.kindMisses, [{ title: "b", want: "learn", got: "gaming" }]);
});

test("quality picks the score inside a kind's band, and the bands keep strictness meaningful", () => {
  const F = require("../extension/src/filter.js");
  const vids = ["gaming:low", "gaming:high", "news:high", "learn:low", "junk:high", "music"].map((id) => ({ id }));
  const content = JSON.stringify(Object.fromEntries(vids.map((v, i) => [`v${i}`, v.id])));
  const out = F.parseResponse(vids, { message: { content } });
  assert.deepStrictEqual(vids.map((v) => out[v.id].score), [3, 5, 5, 6, 2, 5]);
  const hidden = (level) => vids.filter((v) => F.shouldHide(out[v.id], level)).map((v) => v.id);
  assert.deepStrictEqual(hidden("lenient"), ["junk:high"]);
  assert.deepStrictEqual(hidden("balanced"), ["gaming:low", "junk:high"]);
  assert.deepStrictEqual(hidden("strict"), ["gaming:low", "gaming:high", "news:high", "junk:high", "music"]);
  assert.strictEqual(F.buildRequest([{ id: "a", title: "t" }], undefined, [], { json: true }).format.properties.v0.enum.includes("learn:high"), true);
});

test("full checks ask for themes and read them back", () => {
  const F = require("../extension/src/filter.js");
  const v = [{ id: "x", title: "How Rome fell", channel: "History" }];
  const req = F.buildRequest(v, "m", [], { deep: true, json: true });
  assert.ok(req.format.properties.themes);
  assert.ok(!F.buildRequest(v, "m", [], { json: true }).format.properties.themes);
  const out = F.parseResponse(v, { message: { content: '{"v0":"learn:high","themes":["Roman History"," the fall of rome ","x"]}' } });
  assert.strictEqual(out.x.kind, "learn");
  assert.strictEqual(out.x.themes.join("|"), "roman history|the fall of rome");
});

test("goals match without case", () => {
  const F = require("../extension/src/filter.js");
  const out = F.parseResponse([{ id: "x" }], { message: { content: '{"v0":"learn:mid","g0":"crafts & diy"}' } });
  assert.deepStrictEqual(out.x.goals, ["crafts & DIY"]);
});

test("learn, make and think score 6/7/8; 9 and 10 need Scout and Sage both", () => {
  const F = require("../extension/src/filter.js");
  const v = (quality, extra = {}) => F.capScore({ kind: "make", quality, score: 0, pv: F.PROMPT_VERSION, ...extra });
  assert.strictEqual(v("low").score, 6);
  assert.strictEqual(v("mid").score, 7);
  assert.strictEqual(v("top").score, 8); // Scout alone: 8 at most
  const sage = { refined: "m", fast: "learn", fastPv: F.PROMPT_VERSION };
  assert.strictEqual(v("high", { ...sage, fastQuality: "mid" }).score, 8);
  assert.strictEqual(v("top", { ...sage, fast: "junk", fastQuality: "top" }).score, 8); // Scout didn't call it growth
  assert.strictEqual(v("high", { ...sage, fast: "light", fastQuality: "high" }).score, 8);
  assert.strictEqual(v("high", { ...sage, fastQuality: "high" }).score, 9);
  assert.strictEqual(v("top", { ...sage, fastQuality: "top" }).score, 10);
  assert.strictEqual(v("top", { ...sage, fastQuality: "top", fastPv: 2 }).score, 8); // Scout's vote from older rules
  assert.strictEqual(F.capScore({ kind: "light", quality: "top", score: 0, pv: F.PROMPT_VERSION }).score, 5);
  assert.strictEqual(F.capScore({ score: 10, user: "up" }).score, 10); // yours stays
});

test("scores from before the new categories keep what they showed, under the new names", () => {
  const F = require("../extension/src/filter.js");
  const sage = { kind: "deep", quality: "high", refined: "m", pv: 2 };
  const ten = F.capScore({ ...sage, score: 10, fast: "deep", fastScore: 10, goals: ["science"] });
  assert.strictEqual(ten.score, 10);
  assert.strictEqual(ten.kind, "learn");
  assert.strictEqual(F.capScore({ ...sage, score: 10, fast: "deep", fastScore: 8, goals: ["philosophy"] }).kind, "think");
  assert.strictEqual(F.capScore({ ...sage, score: 10, fast: "deep", fastScore: 8 }).score, 9);
  assert.strictEqual(F.capScore({ score: 9, kind: "deep", quality: "mid" }).score, 8);
  const game = F.capScore({ score: 4, kind: "gaming", quality: "mid" });
  assert.strictEqual(game.kind, "light");
  assert.strictEqual(game.goals[0], "games");
  const mine = F.capScore({ score: 9, kind: "deep", user: "kind", goals: ["psychology"] });
  assert.strictEqual(mine.kind, "think");
  assert.strictEqual(mine.score, 9);
  assert.strictEqual(F.forModel({ score: 10, kind: "deep", quality: "high", model: F.DEFAULT_MODEL }, F.DEFAULT_MODEL).score, 9);
});

test("plain-line answers are read, with markdown, colons, brackets and odd case", () => {
  const vids = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }];
  const content = "Here you go:\n**v0** learn:high history\nv1: gaming:mid (games)\n- v2 music entertainment\nv3 Deep : mid Crafts & DIY.\nv4 learning nonsense-goal\nthemes: x";
  const r = F.parseResponse(vids, { message: { content } });
  assert.strictEqual(r.a.score, 8);
  assert.strictEqual(r.a.goals[0], "history");
  assert.strictEqual(r.b.goals[0], "games");
  assert.ok(r.c.music);
  assert.strictEqual(r.d.kind, "learn");
  assert.strictEqual(r.d.goals[0], "crafts & DIY");
  assert.strictEqual(r.e.kind, "learn");
  assert.strictEqual(r.e.goals, undefined);
});

test("a full check's themes come from a plain line too", () => {
  const r = F.parseResponse([{ id: "x" }], { message: { content: "v0 deep:mid science\nthemes: Black Holes, general relativity" } });
  assert.strictEqual(r.x.themes.join("|"), "black holes|general relativity");
});

test("requests ask for lines without a schema, or JSON with one", () => {
  const lines = F.buildRequest([{ id: "a", title: "t" }], "m", [], {});
  assert.strictEqual(lines.format, undefined);
  assert.match(lines.messages[0].content, /one line per video/);
  const json = F.buildRequest([{ id: "a", title: "t" }], "m", [], { json: true, deep: true });
  assert.ok(json.format.properties.themes);
  assert.match(json.messages[0].content, /Reply with JSON only/);
});

test("words that aren't kinds are not taken for one", () => {
  assert.strictEqual(F.parseResponse([{ id: "a" }], { message: { content: "v0 toString history\nv0 is great" } }).a, undefined);
});

test("learn or think about fiction counts as fun; science and making stay", () => {
  const F = require("../extension/src/filter.js");
  const pv = F.PROMPT_VERSION;
  const seen = (kind, themes, goals) => F.capScore({ kind, quality: "mid", score: 7, themes, goals, pv });
  assert.strictEqual(seen("learn", ["science fiction", "physics"]).kind, "light");
  assert.strictEqual(seen("think", ["science fiction", "physics"]).score, 4);
  assert.strictEqual(seen("learn", [], ["games"]).kind, "light");
  assert.strictEqual(seen("learn", ["string theory"], ["science"]).kind, "learn");
  assert.strictEqual(seen("make", ["game development"], ["games"]).kind, "make"); // making a game is making
  assert.strictEqual(F.capScore({ kind: "deep", quality: "mid", score: 8, themes: ["movies"] }).kind, "light"); // old deep dives too
  assert.strictEqual(F.capScore({ kind: "learn", quality: "high", score: 10, themes: ["movies"], user: "up" }).score, 10);
});

test("a new verdict on films, games and books is fun only for plain talk", () => {
  const pv = F.PROMPT_VERSION;
  const now = (title, more = {}) => F.judged({ kind: "learn", quality: "mid", score: 7, themes: ["film history"], goals: ["entertainment"], pv, ...more }, title);
  const seen = now("How one shot tells the whole story");
  assert.deepStrictEqual([seen.kind, seen.score, seen.art], ["learn", 7, F.ART_RULES]);
  assert.strictEqual(F.capScore(seen).kind, "learn"); // read back later, without the title
  assert.deepStrictEqual([now("Some Film Review").kind, now("Some Film Review").score], ["light", 4]);
  assert.strictEqual(F.capScore(now("Some Film Review")).kind, "light");
  assert.strictEqual(now("How one shot works", { themes: ["movie rankings"] }).kind, "light"); // the themes say it too
  assert.strictEqual(now("Top 10 games", { kind: "make", goals: ["games"] }).kind, "make"); // making a game is making
  assert.strictEqual(now("A review of string theory", { themes: ["physics"], goals: ["science"] }).kind, "learn"); // not fiction
  // The theory shows and lists of paintings are fun, whatever their goal; "game
  // theory" can also be the maths.
  assert.strictEqual(now("Film Theory: how it ends", { themes: ["storytelling"], goals: ["history"] }).kind, "light");
  assert.strictEqual(now("Game Theory: how it ends", { themes: ["x"], goals: ["games"] }).kind, "light");
  assert.strictEqual(now("Game Theory: the basics", { themes: ["maths"], goals: ["science"] }).kind, "learn");
  assert.strictEqual(now("The 12 most famous paintings", { themes: ["art history"], goals: ["art"] }).kind, "light");
  assert.strictEqual(now("Why famous paintings last", { themes: ["art history"], goals: ["art"] }).kind, "learn");
  // Your marks and music are never judged.
  assert.deepStrictEqual(now("Some Film Review", { user: "up", score: 9 }).score, 9);
  assert.strictEqual(now("Some Film Review", { user: "up" }).art, undefined);
  assert.strictEqual(now("Film score", { kind: "music", music: true }).art, undefined);
});

test("which fun Sage looks at once more: the work and its craft, no plain talk", () => {
  const maybe = (title, more = {}, channel = "") => F.maybeEssay({ kind: "light", themes: [], ...more }, title, channel);
  assert.ok(maybe("Why the ending of this film works"));
  assert.ok(maybe("The long shot", { themes: ["cinematography"] }, "Some Films"));
  assert.ok(!maybe("Why cats fall over")); // no work
  assert.ok(!maybe("We play a game")); // nothing about the craft
  assert.ok(!maybe("Why this film works, a review"));
  assert.ok(!maybe("How it works", { themes: ["movie rankings", "film"] }));
  assert.ok(!maybe("Game Theory: how it works"));
  assert.ok(maybe("Some Film Review", { fiction: true })); // Scout said learn or think
  // The title says it's an essay: that's enough, also with words for plain talk.
  assert.ok(maybe("Some Name | Video Essay"));
  assert.ok(maybe("A movie-essay: ranked"));
  // Never one, also when Scout said learn or think.
  for (const title of ["Film Theory: how it ends", "Game Theory: how it ends", "20 most famous paintings", "Paintings slideshow"]) assert.ok(!maybe(title, { fiction: true }), title);
  assert.ok(maybe("Why these are the greatest paintings", { fiction: true }));
  // Sage's answer about just that counts without the words for plain talk.
  const learn = { kind: "learn", quality: "mid", score: 7, themes: ["film"], pv: F.PROMPT_VERSION };
  assert.deepStrictEqual([F.judged(learn, "Some Film Review").kind, F.judged(learn, "Some Film Review", true).kind], ["light", "learn"]);
});

test("saved junk from a closer look that never read the page goes back to the first look", () => {
  const saved = { kind: "junk", quality: "low", score: 0, deep: true, page: false, thumbnail: true, full: "junk", fast: "make", pv: F.PROMPT_VERSION, model: "m" };
  const shown = (extra) => F.capScore({ ...saved, ...extra });
  assert.deepStrictEqual([shown().kind, shown().quality, shown().score], ["make", "mid", 7]);
  assert.strictEqual(F.shouldHide(shown(), "strict"), false);
  assert.strictEqual(F.forModel(saved, "m").score, 7);
  // Sage's: Scout's rating counts, but its junk is never an agreement for a 9.
  const sage = { refined: "sage", fastQuality: "high", fastPv: F.PROMPT_VERSION };
  assert.strictEqual(shown(sage).score, 8);
  assert.strictEqual(shown({ ...sage, fastQuality: "top" }).score, 8);
  assert.strictEqual(shown({ fast: "gaming" }).kind, "light"); // names from before 0.28.0
  assert.strictEqual(shown({ fast: "deep", goals: ["philosophy"], pv: 2 }).kind, "think");
  assert.strictEqual(shown({ fast: "deep", pv: 2 }).score, 7);
  assert.strictEqual(shown({ fast: "music" }).music, true);
  // These stay as they are.
  for (const extra of [{ page: true }, { page: undefined }, { fast: "junk" }, { fast: 7 }, { fast: undefined }, { deep: undefined }, { user: "junk" }, { user: "hide" }]) {
    assert.deepStrictEqual([shown(extra).kind, shown(extra).score], ["junk", 0], JSON.stringify(extra));
  }
  assert.strictEqual(saved.kind, "junk"); // what's saved isn't rewritten
});

test("a title that says lesson, and never a song's", () => {
  for (const t of ["Music Theory Masterclass 1: Drilling the Basics", "How I wish Scales & Modes were explained to me as a student", "What Makes This Song Great?", "History of Jazz", "First 7 Chords To Learn on Guitar"]) assert.ok(F.lesson(t), t);
  for (const t of ["Future - Konnichiwa (Official Music Video)", "Late night jazz playlist", "Chopin - Nocturne op.9 No.2", "music that makes 4 hours feel like 40 minutes", ""]) assert.ok(!F.lesson(t), t);
});

test("a saved lesson that YouTube's category made music gets Scout's call back", () => {
  const saved = { ...F.MUSIC, category: "Music", deep: true, refined: "sage", model: "sage", pv: 3, fast: "learn", fastScore: 7, fastQuality: "mid", fastModel: "scout", fastPv: 3, goals: ["music making"], t: 5 };
  const back = F.lessonBack(saved, "One Hour of Music Theory Basics!");
  assert.deepStrictEqual([back.kind, back.score, back.music, back.refined, back.model, back.goals[0], back.t], ["learn", 7, undefined, undefined, "scout", "music making", 5]);
  // A song Scout took for a lesson, your own mark, and music by the AI's own word stay.
  assert.strictEqual(F.lessonBack(saved, "Native American Flute for Meditation"), null);
  assert.strictEqual(F.lessonBack({ ...saved, user: "kind" }, "One Hour of Music Theory Basics!"), null);
  assert.strictEqual(F.lessonBack({ ...F.MUSIC, pv: 3 }, "One Hour of Music Theory Basics!"), null);
  assert.strictEqual(F.lessonBack(back, "One Hour of Music Theory Basics!"), null);
  // Scout's word wasn't kept: it's asked once more, as for old music.
  const { fast, ...plain } = saved;
  const again = F.lessonBack(plain, "Duduk Lesson 1");
  assert.deepStrictEqual([again.music, again.pv, again.refined, again.category], [true, 2, undefined, undefined]);
});

test("talk about a game's latest changes is fun, how balance works is not", () => {
  const talk = (title, more = {}) => F.judged({ kind: "learn", quality: "mid", score: 7, themes: ["game mechanics", "game analysis"], goals: ["games"], pv: 3, ...more }, title);
  const buffs = talk("Hero Buffs Are Very Disappointing | Analysis");
  assert.deepStrictEqual([buffs.kind, F.maybeEssay(buffs, "Hero Buffs Are Very Disappointing | Analysis", "x")], ["light", false]);
  assert.strictEqual(talk("New hero tier list, latest patch").kind, "light");
  assert.strictEqual(talk("Why Are Games So Hard To Balance?").kind, "learn");
  assert.strictEqual(talk("Rome, for history buffs", { goals: ["history"], themes: ["roman empire"] }).kind, "learn");
});

test("surely a lesson: not a song that's only named like one", () => {
  for (const t of ["As Much MUSIC THEORY As I Can Teach In 1 hour", 'What Makes This Song Great? "More Than a Feeling" BOSTON', "Amazing Grace Easy Piano Tutorial", "Duduk Lesson 1- How to Prepare the Duduk to Play", "How I wish HARMONY was explained to me as a student"]) assert.ok(F.lesson(t) && F.surelyLesson(t), t);
  for (const t of ["What Makes You Beautiful", "Learning to Fly", "How to Save a Life", "Story of My Life", "Breakdown", "Crash Course in Brain Surgery", "Lesson Learned", "Piano Lesson - Michael Nyman", "Swimming Lessons", "This Song Is About You", "The Music Theory Song", "Tutorial", "4 Chords", "How to Write a Love Song", "Circle of Fifths", "Chord Progression", "Graham Nash - Songs For Beginners (Full Album)"]) assert.ok(!F.surelyLesson(t), t);
});

test("a making-of that Scout calls fun counts as make", () => {
  const now = (title, more = {}) => F.judged({ kind: "light", quality: "mid", score: 4, goals: ["filmmaking"], pv: 3, ...more }, title);
  for (const title of [
    "The Making of Some Game",
    "Some Film: Part Two | Stunts and Practical Effects | Behind the Scenes",
    "What Some Films Look Like Behind the Scenes",
    "Some Actor Breaks Down Some Film's Opening Scene",
    "The Stunt Team Break Down the Bridge Sequence",
    "A Cinematographer on Lighting a Forest at Night",
    "How Some Game Was Made",
    "How Some Film Was Shot on a Phone",
    "How a Small Crew Built a Harbour for Some Film",
  ]) assert.deepStrictEqual([now(title).kind, now(title).score], ["make", 7], title);
  for (const title of [
    "We React to the Making of Some Game",
    "Behind the Scenes: Funny Moments",
    // Alone it's mostly promo, music videos and vlogs.
    "Some Film: Part Two | Behind the Scenes",
    "Some Singer - Some Song (Behind The Scenes)",
    "Our Wedding Day Vlog | Behind the Scenes",
    "The Making of Some Film | Official Featurette",
    "The Making of a Serial Killer",
    "How Some Rapper Was Shot in Some City",
    "How a Cop Was Shot on Duty",
    "Lawyer Breaks Down a Scene From Some Film",
    "How Some Star Created the Biggest Scam of the Year",
    "How Some Singer Was Made Famous",
    "The Making of Our Garden Shed",
    "How a Dragon Is Created",
    "How the Old Kingdom Was Built | Lore",
    "How the Sequel Would've Been Made in My World",
    "How the Player Was Shot Down",
    "Some Film Review",
    "Building the Biggest Tower in Some Game",
  ]) assert.strictEqual(now(title).kind, "light", title);
  // Only fun: junk stays junk, and your own marks stay yours.
  assert.strictEqual(now("The Making of Some Game", { kind: "junk", score: 1 }).kind, "junk");
  assert.strictEqual(now("The Making of Some Game", { user: "kind" }).kind, "light");
});
