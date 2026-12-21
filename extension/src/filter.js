// The AI filter's brain: the prompt we send to the local model, and how we
// read its answer. Shared by the background script and the tests.

(function (root) {
  const DEFAULT_MODEL = "gemma3:4b";
  const OLLAMA_URL = "http://localhost:11434";

  // A video is hidden when its score is below the threshold for the
  // chosen strictness. Scores run from 0 (pure junk) to 10 (life-changing).
  const STRICTNESS = {
    lenient: { label: "Lenient: only obvious junk", threshold: 2 },
    balanced: { label: "Balanced", threshold: 4 },
    strict: { label: "Strict: only clearly worthwhile videos", threshold: 6 },
  };

  // Kept short: on a laptop every prompt token costs time on each request.
  const SYSTEM_PROMPT = `You rate YouTube videos for someone who wants to grow, not to be hooked. Judge what the title promises.
0-2 junk: rage-bait, outrage/"DESTROYED"/"DISMANTLES" debates, drama, gossip, clickbait, pranks, memes, compilations, reaction videos, shouting titles.
3-5 neutral: entertainment, gaming, trailers, light hobbies.
-1 music: songs, albums, DJ mixes, jazz/lo-fi/ambient/study playlists, concerts. Music is not scored, answer -1. (A documentary or lesson ABOUT music is scored normally.)
6-10 growth: teaches a skill, explains science/history/ideas, serious craft or art, thoughtful long conversations, health done properly.
Use the length too: a clip under 2 minutes is rarely growth; a long lecture, interview or documentary often is. A description, when given, says more than the title.
Also junk (0-2): conspiracy and fear hooks ("They hid...", "turned down $X to warn you", "nobody is telling you"); streamer and YouTuber drama (rage quits, feuds, "X fails to understand Y"); arrests and outrage stories; manifestation, "frequency healing", astrology and other pseudo-science; meme and slang origins, sound effects; AI hype titles ("EVERYTHING changes now", "X just made Y look ridiculous") with no specific subject.
Judge the substance, not the volume: a loud word ("INSANE", "MASSIVE", "Must Die") on a useful topic (tools, science, craft, a long video essay) is still 5-7; junk is when the hook IS the content.
Examples: "Pro-Choice Student DESTROYED by Logic!" 1. "I Played 100% of Some Game" 3. "Movie Reaction! First Time Watching" 2. "How Index Funds Work" 8. "The Making of Outer Wilds - Documentary" 7.
Reply with JSON only, one score per video id, like {"v0": 3, "v1": 7, "v2": -1}.`;

  // Scores are keyed by video id ("v0", "v1", ...) so a skipped or extra
  // item can't shift every score onto the wrong video.
  const key = (i) => `v${i}`;

  // A schema keeps the answer compact ({"v0":1,"v1":7,...}, ~5 tokens per
  // video). Without it the model wrapped its answer in markdown and
  // newlines, writing three times as many tokens at the same speed.
  function responseSchema(n) {
    const properties = {};
    for (let i = 0; i < n; i++) properties[key(i)] = { type: "integer", minimum: -1, maximum: 10 };
    return { type: "object", properties, required: Object.keys(properties) };
  }

  function correctionsText(corrections) {
    if (!corrections || !corrections.length) return "";
    const lines = corrections.map(
      (c) => `"${clean(c.title, 100)}" (${clean(c.channel, 40) || "?"}): ${c.vote === "good" ? "keep, score 7+" : "junk, score 0-2"}`
    );
    return `\nThis viewer's own verdicts on similar videos (follow their taste):\n${lines.join("\n")}`;
  }

  function clean(text, max) {
    return String(text || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max);
  }

  // videos: [{ id, title, channel }]
  // corrections: [{ title, channel, vote: "good" | "junk" }], the viewer's
  // own thumbs up/down, shown to the model as examples of their taste.
  function buildRequest(videos, model, corrections) {
    const lines = videos.map((v, i) => {
      const facts = [
        v.category && `YouTube category: ${v.category}`,
        v.duration && `length ${v.duration}`,
        clean(v.meta, 80),
        v.tags && v.tags.length && `tags: ${clean(v.tags.slice(0, 8).join(", "), 120)}`,
      ]
        .filter(Boolean)
        .join(", ");
      const about = clean(v.description, v.category ? 400 : 160);
      return (
        `${key(i)}: "${clean(v.title, 150)}" (${clean(v.channel, 40) || "unknown channel"})` +
        (facts ? ` [${facts}]` : "") +
        (about ? ` - ${about}` : "")
      );
    });
    return {
      model: model || DEFAULT_MODEL,
      stream: false,
      think: false,
      format: responseSchema(videos.length),
      keep_alive: "30m",
      // Cap the answer length: some models never stop when forced into JSON.
      options: { temperature: 0, num_predict: 160 },
      messages: [
        { role: "system", content: SYSTEM_PROMPT + correctionsText(corrections) },
        { role: "user", content: lines.join("\n") },
      ],
    };
  }

  // Returns { [videoId]: { score } } for the videos the model rated.
  // Reads "v3": 7 style pairs wherever they appear, so stray text, code
  // fences or a missing brace don't lose the answer.
  function parseResponse(videos, body) {
    const content = body && body.message && body.message.content;
    if (typeof content !== "string") return {};
    const out = {};
    const pairs = content.matchAll(/"?v(\d+)"?\s*[:=]\s*"?(-?\d+(?:\.\d+)?)/g);
    for (const [, index, value] of pairs) {
      const video = videos[Number(index)];
      const score = Number(value);
      if (!video || !Number.isFinite(score) || out[video.id]) continue;
      out[video.id] = verdictFor(score);
    }
    if (Object.keys(out).length) return out;
    // Fallback: a bare list of scores, in order.
    const list = content.match(/\[([\d\s,.]+)\]/);
    if (list) {
      list[1].split(",").forEach((raw, i) => {
        const score = Number(raw.trim());
        if (videos[i] && raw.trim() !== "" && Number.isFinite(score)) {
          out[videos[i].id] = verdictFor(score);
        }
      });
    }
    return out;
  }

  // Music isn't rated (it's fine as background, never "growth"): it gets a
  // 🎵 badge and is never filtered.
  const MUSIC = { score: 5, music: true };
  function verdictFor(score) {
    if (score < 0) return { ...MUSIC };
    return { score: Math.min(10, Math.round(score)) };
  }

  // Reads the full description, tags and category from a video's watch
  // page HTML (the ytInitialPlayerResponse JSON embedded in it). Pulls out
  // single JSON values with regexes instead of parsing the whole object,
  // so it keeps working when unrelated parts of the page change.
  function parseWatchPage(html) {
    const str = (name) => {
      const m = html.match(new RegExp(`"${name}":("(?:[^"\\\\]|\\\\.)*")`));
      if (!m) return "";
      try {
        return JSON.parse(m[1]);
      } catch (e) {
        return "";
      }
    };
    let tags = [];
    const k = html.match(/"keywords":(\[(?:"(?:[^"\\]|\\.)*",?)*\])/);
    if (k) {
      try {
        tags = JSON.parse(k[1]);
      } catch (e) {
        tags = [];
      }
    }
    return { description: str("shortDescription"), category: str("category"), tags };
  }

  function shouldHide(verdict, strictness) {
    if (!verdict || verdict.music) return false;
    const level = STRICTNESS[strictness] || STRICTNESS.balanced;
    return verdict.score < level.threshold;
  }

  // Compares scores with the hand-labelled benchmark (bench/benchmark.json).
  // scores: { [index]: number }.
  function summarizeBenchmark(videos, scores, strictness) {
    let correct = 0;
    let junkCaught = 0;
    let junkTotal = 0;
    let keepKept = 0;
    let keepTotal = 0;
    let errorSum = 0;
    let answered = 0;
    const misses = [];
    videos.forEach((v, i) => {
      const score = scores[i];
      if (v.label === "junk") junkTotal++;
      else keepTotal++;
      if (typeof score !== "number") {
        misses.push({ title: v.title, label: v.label, target: v.target, score: null });
        return;
      }
      answered++;
      errorSum += Math.abs(score - v.target);
      const hidden = shouldHide({ score }, strictness);
      const right = (v.label === "junk") === hidden;
      if (right) correct++;
      else misses.push({ title: v.title, label: v.label, target: v.target, score });
      if (v.label === "junk" && hidden) junkCaught++;
      if (v.label !== "junk" && !hidden) keepKept++;
    });
    const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
    return {
      accuracy: pct(correct, videos.length),
      junkCaught: pct(junkCaught, junkTotal),
      keepKept: pct(keepKept, keepTotal),
      averageError: answered ? Math.round((errorSum / answered) * 10) / 10 : null,
      unanswered: videos.length - answered,
      misses,
    };
  }

  const api = {
    summarizeBenchmark,
    DEFAULT_MODEL,
    OLLAMA_URL,
    STRICTNESS,
    MUSIC,
    parseWatchPage,
    SYSTEM_PROMPT,
    buildRequest,
    parseResponse,
    shouldHide,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT_FILTER = api;
})(globalThis);
