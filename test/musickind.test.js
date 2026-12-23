const test = require("node:test");
const assert = require("node:assert");
const M = require("../extension/src/musickind.js");

// Made-up and well-known public titles only: the repo is public.
const cases = [
  ["Interstellar Main Theme (Extra Extended)", "Hans Zimmer - Topic", "soundtracks"],
  ["Spirited Away OST - One Summer's Day", "Studio Music", "soundtracks"],
  ["Persona 5 Video Game Music for studying", "GameScores", "soundtracks"],
  ["Khruangbin: Tiny Desk Concert", "NPR Music", "live"],
  ["Live at KEXP: full performance", "KEXP", "live"],
  ["Rainy café jazz for a slow morning", "JAZZ IS EVERYWHERE", "jazz"],
  ["Bossa nova for coffee", "Cafe Music BGM channel", "jazz"],
  ["Chopin - Nocturne Op. 9 No. 2", "Essential Classics", "classical"],
  ["Bach: Cello Suites, BWV 1007", "Museum Melodies", "classical"],
  ["Spokojna muzyka klasyczna do nauki", "Polskie Radio", "classical"],
  ["lofi hip hop radio - beats to relax/study to", "Lofi Girl", "lofi"],
  ["jazzhop café: lo-fi beats", "Chill Corner", "lofi"],
  ["gloomy days | quiet rainy ambience", "The Void Room", "ambient"],
  ["8 hours of rain and piano for deep sleep", "Calm Waves", "ambient"],
  ["Deep focus music for programming", "Lounge Focus", "focus"],
  ["Muzyka do nauki i pracy", "Studio Relaks", "focus"],
  ["Berlin techno set 2024", "Club Sounds", "electronic"],
  ["Synthwave mix for night drives", "Neon Roads", "electronic"],
  ["Mac Miller - Good News", "Mac Miller - Topic", "hiphop"],
  ["Shoegaze mix: walls of sound", "Fuzz Radio", "rock"],
  ["Some song", "Some Artist", "other"],
  ["My Mix", "Hans Zimmer, Some Band and more", "other"],
  ["Stay", "Arsen Petrosyan", "other"],
];

test("music kinds from title and channel", () => {
  for (const [title, channel, want] of cases) assert.strictEqual(M.musicKind(title, channel), want, `${title} · ${channel}`);
});

test("kinds have names, other has one too", () => {
  assert.strictEqual(M.nameOf("jazz"), "Jazz");
  assert.strictEqual(M.nameOf("other"), "Other music");
  assert.ok(M.KINDS.length >= 8);
});

test("words match whole words, not inside others", () => {
  assert.strictEqual(M.musicKind("Strapped", "Trapeze Artists"), "other"); // not "rap"/"trap"
  assert.strictEqual(M.musicKind("Rocky road", "Bakers"), "other"); // not "rock"
  assert.strictEqual(M.musicKind("Ostatni raz", "Zespół"), "other"); // not "ost"
  assert.strictEqual(M.musicKind("Bachata mix", "Latino"), "other"); // not "bach"
  assert.strictEqual(M.musicKind("Swingers", "Band"), "other"); // not "swing"
  assert.strictEqual(M.musicKind("Symphonic metal night", "X"), "classical"); // a stem
  assert.strictEqual(M.musicKind("Movie soundtracks to relax", "X"), "soundtracks"); // plural
});

test("a vague title takes its channel's kind", () => {
  const got = M.musicKinds([
    { id: "a", title: "Late night jazz in Paris", channel: "Attic Records" },
    { id: "b", title: "Bossa for rainy days", channel: "Attic Records" },
    { id: "c", title: "Volume 3", channel: "Attic Records" },
    { id: "d", title: "Volume 4", channel: "Lonely Channel" },
  ]);
  assert.deepStrictEqual(got.get("c"), { kind: "jazz", how: "channel" });
  assert.deepStrictEqual(got.get("a"), { kind: "jazz", how: "title" });
  assert.deepStrictEqual(got.get("d"), { kind: "other", how: "none" });
});

test("Scout's answer: lines or JSON, spelled its own way; unknown kinds are left out", () => {
  const vs = ["a", "b", "c", "d", "e"].map((id) => ({ id, title: id, channel: "x" }));
  const say = (content) => M.parseResponse(vs, { message: { content } });
  assert.deepStrictEqual(say("v0 jazz\n**v1**: Hip-Hop\nv2 - lo-fi\nv3 polka\nv4 (other)"), {
    a: { musicKind: "jazz" }, b: { musicKind: "hiphop" }, c: { musicKind: "lofi" }, e: { musicKind: "other" },
  });
  assert.deepStrictEqual(say('{"v0": "soundtrack", "v1": "rock"}'), { a: { musicKind: "soundtracks" }, b: { musicKind: "rock" } });
  assert.deepStrictEqual(say(undefined), {});
});
