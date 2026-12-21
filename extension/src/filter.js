// The AI filter's brain: the prompt we send to the local model, and how we
// read its answer. Shared by the background script and the tests.

(function (root) {
  const DEFAULT_MODEL = "gemma3:4b";
  // Bump when the prompt or answer format changes, so old scores are redone.
  // Saved scores live in storage.local under "s<version>:<videoId>".
  const SCORE_VERSION = 6;
  const scoreKey = (id) => `s${SCORE_VERSION}:${id}`;
  // Scores saved before 0.8.1 don't say which model gave them; it was this one.
  const LEGACY_MODEL = "gemma3:4b";
  const OLD_MODEL = "old model";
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
  // A full check: one video with its page, transcript and thumbnail.
  const DEEP_NOTE = `
This is a full check of one video. Besides the card you get what its page says (description, tags, YouTube category), the start of its transcript when there is one, and its thumbnail image. The transcript shows what the video really is, so trust it over the title. A thumbnail with a shocked face, red arrows or huge text is a clickbait sign, but a calm topic in a loud thumbnail is still judged by the topic.`;

  function buildRequest(videos, model, corrections, opts = {}) {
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
        (about ? ` - ${about}` : "") +
        (v.transcript ? `\n  Transcript start: ${clean(v.transcript, 1200)}` : "")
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
        { role: "system", content: SYSTEM_PROMPT + (opts.deep ? DEEP_NOTE : "") + correctionsText(corrections) },
        {
          role: "user",
          content: lines.join("\n"),
          ...(opts.images && opts.images.length ? { images: opts.images } : {}),
        },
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

  // Reads one JSON value that follows "key": in a page, by matching
  // brackets and quotes, so it works on the huge ytInitialPlayerResponse
  // without parsing the whole page (and keeps working when unrelated parts
  // of it change).
  function jsonAfter(html, key) {
    const at = html.indexOf(`"${key}":`);
    if (at < 0) return undefined;
    let i = at + key.length + 3;
    const first = html[i];
    if (first === '"') {
      let j = i + 1;
      while (j < html.length && html[j] !== '"') j += html[j] === "\\" ? 2 : 1;
      try {
        return JSON.parse(html.slice(i, j + 1));
      } catch (e) {
        return undefined;
      }
    }
    if (first !== "[" && first !== "{") return undefined;
    let depth = 0;
    let inString = false;
    for (let j = i; j < html.length && j < i + 200000; j++) {
      const c = html[j];
      if (inString) {
        if (c === "\\") j++;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === "[" || c === "{") depth++;
      else if (c === "]" || c === "}") {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(html.slice(i, j + 1));
          } catch (e) {
            return undefined;
          }
        }
      }
    }
    return undefined;
  }

  // What a video's own page says about it: full description, uploader's
  // tags, YouTube's category, and where its captions are (manual captions
  // in English first, then any language, then auto-generated).
  function parseWatchPage(html) {
    const captionUrl = pickCaptionUrl(jsonAfter(html, "captionTracks"));
    const tags = jsonAfter(html, "keywords");
    const description = jsonAfter(html, "shortDescription");
    const category = jsonAfter(html, "category");
    return {
      description: typeof description === "string" ? description : "",
      category: typeof category === "string" ? category : "",
      tags: Array.isArray(tags) ? tags.filter((t) => typeof t === "string") : [],
      captionUrl,
    };
  }

  // Best caption track: manual English, then manual any language, then
  // auto-generated English, then anything.
  function pickCaptionUrl(tracks) {
    if (!Array.isArray(tracks) || !tracks.length) return "";
    const rank = (t) => (t.kind === "asr" ? 2 : 0) + (/^en/.test(t.languageCode || "") ? 0 : 1);
    const best = tracks.filter((t) => t && t.baseUrl).sort((a, b) => rank(a) - rank(b))[0];
    return best ? best.baseUrl : "";
  }

  // Caption text from YouTube's json3 caption format.
  function parseTranscript(json) {
    const events = (json && json.events) || [];
    return events
      .flatMap((e) => (e.segs || []).map((s) => s.utf8 || ""))
      .join("")
      .replace(/\s+/g, " ")
      .trim();
  }

  // A saved score as it counts for the model in use now: one that another
  // model gave becomes provisional ("quick"), so it still shows at once but
  // gets scored again. Your votes and rule answers don't depend on a model.
  function forModel(verdict, model) {
    if (!verdict || verdict.user || verdict.rule) return verdict;
    if (verdict.quick && verdict.quick !== OLD_MODEL) return verdict;
    const { quick, ...rest } = verdict;
    return (rest.model || LEGACY_MODEL) === (model || DEFAULT_MODEL) ? rest : { ...rest, quick: OLD_MODEL };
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
    LEGACY_MODEL,
    OLD_MODEL,
    OLLAMA_URL,
    STRICTNESS,
    MUSIC,
    SCORE_VERSION,
    scoreKey,
    parseWatchPage,
    parseTranscript,
    pickCaptionUrl,
    jsonAfter,
    SYSTEM_PROMPT,
    buildRequest,
    parseResponse,
    forModel,
    shouldHide,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT_FILTER = api;
})(globalThis);
