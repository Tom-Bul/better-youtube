// The quick first pass: answers in under a millisecond, before the AI model
// is asked. Two parts:
//  - rules for the most obvious junk (clips under a minute, pranks, ...);
//  - a small word-counting model (naive Bayes) that learns from every score
//    the AI gives and every 👍/👎 you give, so it gets better the more you
//    browse. It only answers when it is confident; otherwise it says nothing.
// Its answers are provisional: the AI checks those videos later and its
// score replaces the quick one.

(function (root) {
  // Titles that are almost always music, never anything else.
  const MUSIC_WORDS =
    /\b(full album|vinyl (mix|rip|set)|lo-?fi (beats|hip hop|mix)|jazz (mix|playlist|radio)|dj mix|official (music |lyric )?video|official (audio|visuali[sz]er)|ambient music|music for (study|studying|work|sleep|focus)|original (motion picture |video game |series )?(soundtrack|score)|soundtrack (mashup|tribute|mix|compilation|suite)|lyric video|visuali[sz]er|live performance|remix|playlist|ambien(t|ce)|slowed|(relaxing|calming|background|study|focus|work|sleep|meditation|piano|classical|jazz|chill) music|(ambient|my|piano|jazz|chill) mix|\d+ ?(hours?|hr) (loop|edit|version|mix|extended))\b|\((official )?(lyrics?|audio)( video)?\)|\[(lyrics?|audio)\]/i;
  // Channels that only post music: YouTube's auto-made "Artist - Topic"
  // channels and VEVO. "OST" is matched with its capitals only.
  const MUSIC_CHANNEL = /( - Topic|VEVO)$/i;
  const OST = /\bOST\b/;
  // score: what the rule gives. Junk rules hide at once; "music mix" just
  // saves the AI a question (mixes are fine as background, never growth).
  const RULES = [
    {
      test: (v) => /^Mix - /.test(v.title || "") || MUSIC_WORDS.test(v.title || "") || OST.test(v.title || "") || MUSIC_CHANNEL.test((v.channel || "").trim()),
      rule: "music",
      music: true,
      final: true,
    },
    { test: (v) => seconds(v.duration) > 0 && seconds(v.duration) < 60, rule: "under a minute", score: 1 },
    // Rage-bait debate titles: a capitalised "DESTROYED"/"DISMANTLES" is
    // the hook every time. Case-sensitive on purpose: "destroys" in normal
    // writing ("how stress destroys sleep") is fine.
    {
      test: (v) => /\b(DESTROY(S|ED)?|DISMANTLE[SD]?|OWNED|SHUTS? DOWN|HUMILIAT(ES|ED)|MELTDOWN|TRIGGERED|SCHOOLED)\b/.test(v.title || ""),
      rule: "rage-bait title",
      score: 1,
      final: true,
    },
    {
      test: (v) =>
        /#shorts\b|\bprank(s|ed)?\b|gone wrong|\bmukbang\b|try not to laugh|tiktok compilation|\bfails? compilation\b|\bfunniest\b/i.test(
          v.title || ""
        ),
      rule: "clickbait pattern",
      score: 1,
    },
  ];

  // Confidence needed before the word model gives a score, and how much it
  // must have learned first.
  const MIN_DOCS = 60;
  const MIN_PER_CLASS = 20;
  const MIN_KNOWN_FEATURES = 3;
  const CONFIDENT = 0.92;
  const GOOD_SCORE = 7;
  const JUNK_SCORE = 2;

  function seconds(duration) {
    if (!duration) return 0;
    const parts = String(duration).split(":").map(Number);
    if (parts.some((n) => !Number.isFinite(n))) return 0;
    return parts.reduce((total, n) => total * 60 + n, 0);
  }

  const STOP = new Set(
    "the a an and or of to in on for with is are was be this that it my your you i we how what why who at by from as vs".split(" ")
  );

  // What the word model looks at: title words, the channel, shouting (ALL
  // CAPS words, "!!"), emoji, and the video's length.
  function features(v) {
    const title = String(v.title || "");
    const words = (title.toLowerCase().match(/[\p{L}\p{N}']+/gu) || [])
      .map((w) => w.replace(/'/g, ""))
      .filter((w) => w.length > 1 && !STOP.has(w));
    const out = new Set(words.map((w) => `w:${w}`));
    for (let i = 0; i + 1 < words.length; i++) out.add(`b:${words[i]}_${words[i + 1]}`);
    const caps = (title.match(/\b[A-Z]{3,}\b/g) || []).filter((w) => !/^[IVXLC]+$/.test(w));
    if (caps.length >= 2) out.add("f:shouting");
    if (/!{1,}/.test(title)) out.add("f:exclaim");
    if (/\p{Extended_Pictographic}/u.test(title)) out.add("f:emoji");
    const secs = seconds(v.duration);
    if (secs) out.add(secs < 240 ? "f:len_short" : secs < 1200 ? "f:len_mid" : "f:len_long");
    if (v.channel) out.add(`c:${String(v.channel).trim().toLowerCase()}`);
    return [...out];
  }

  function emptyModel() {
    return { docs: { good: 0, junk: 0 }, f: {} };
  }

  // label: "good" or "junk". weight: your own corrections count more.
  function train(model, v, label, weight = 1) {
    if (label !== "good" && label !== "junk") return model;
    const idx = label === "good" ? 0 : 1;
    model.docs[label] += weight;
    for (const f of features(v)) {
      const c = (model.f[f] ||= [0, 0]);
      c[idx] += weight;
    }
    return model;
  }

  // What an AI score teaches the word model: clear scores only.
  function labelForScore(score) {
    if (typeof score !== "number" || score < 0) return null;
    if (score >= 7) return "good";
    if (score <= 2) return "junk";
    return null;
  }

  // Probability that the video is worth keeping, or null when the model
  // hasn't learned enough (in general or about these particular words).
  function probabilityGood(model, v) {
    const { good, junk } = model.docs;
    if (good + junk < MIN_DOCS || good < MIN_PER_CLASS || junk < MIN_PER_CLASS) return null;
    let logOdds = Math.log(good / junk);
    let known = 0;
    for (const f of features(v)) {
      const c = model.f[f];
      if (!c || c[0] + c[1] < 2) continue;
      known++;
      // Laplace smoothing; features are counted per video.
      logOdds += Math.log((c[0] + 1) / (good + 2)) - Math.log((c[1] + 1) / (junk + 2));
    }
    if (known < MIN_KNOWN_FEATURES) return null;
    return 1 / (1 + Math.exp(-logOdds));
  }

  // The quick verdict for one video, or null to leave it to the AI.
  function quickVerdict(model, v) {
    for (const r of RULES) {
      if (!r.test(v)) continue;
      // A final rule answer is never sent to the AI; the others are checked.
      if (r.music) return { score: 5, music: true, rule: r.rule };
      return r.final ? { score: r.score, rule: r.rule } : { score: r.score, quick: "rule", reason: r.rule };
    }
    const p = model ? probabilityGood(model, v) : null;
    if (p === null) return null;
    if (p >= CONFIDENT) return { score: GOOD_SCORE, quick: "words", reason: `quick guess ${Math.round(p * 100)}% good` };
    if (p <= 1 - CONFIDENT) return { score: JUNK_SCORE, quick: "words", reason: `quick guess ${Math.round((1 - p) * 100)}% junk` };
    return null;
  }

  // Keeps the stored model small: drops words seen only once when it grows.
  function prune(model, maxFeatures = 20000) {
    const keys = Object.keys(model.f);
    if (keys.length <= maxFeatures) return model;
    for (const k of keys) {
      const c = model.f[k];
      if (c[0] + c[1] <= 1) delete model.f[k];
    }
    return model;
  }

  const api = { seconds, features, emptyModel, train, labelForScore, probabilityGood, quickVerdict, prune, RULES };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT_QUICK = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
