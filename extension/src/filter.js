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
3-5 neutral: entertainment, gaming, music, trailers, light hobbies.
6-10 growth: teaches a skill, explains science/history/ideas, serious craft or art, thoughtful long conversations, health done properly.
Examples: "Pro-Choice Student DESTROYED by Logic!" 1. "I Played 100% of Some Game" 3. "Movie Reaction! First Time Watching" 2. "How Index Funds Work" 8. "The Making of Outer Wilds - Documentary" 7.
Reply with JSON only: a score for each video id.`;

  // The answer is keyed by video id ("v0", "v1", ...) so a skipped or extra
  // item can't shift every score onto the wrong video.
  const key = (i) => `v${i}`;

  function responseSchema(n) {
    const properties = {};
    for (let i = 0; i < n; i++) properties[key(i)] = { type: "integer", minimum: 0, maximum: 10 };
    return { type: "object", properties, required: Object.keys(properties) };
  }

  function clean(text, max) {
    return String(text || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max);
  }

  // videos: [{ id, title, channel }]
  function buildRequest(videos, model) {
    const lines = videos.map(
      (v, i) => `${key(i)}: "${clean(v.title, 150)}" (${clean(v.channel, 40) || "unknown channel"})`
    );
    return {
      model: model || DEFAULT_MODEL,
      stream: false,
      think: false,
      format: responseSchema(videos.length),
      keep_alive: "30m",
      // Cap the answer length: some models never stop when forced into JSON.
      options: { temperature: 0, num_predict: 8 * videos.length + 20 },
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: lines.join("\n") },
      ],
    };
  }

  // Returns { [videoId]: { score } } for the videos the model rated.
  function parseResponse(videos, body) {
    const content = body && body.message && body.message.content;
    if (typeof content !== "string") return {};
    let data;
    try {
      data = JSON.parse(content);
    } catch (e) {
      const m = content.match(/\{[\s\S]*\}/);
      if (!m) return {};
      try {
        data = JSON.parse(m[0]);
      } catch (e2) {
        return {};
      }
    }
    const out = {};
    if (!data || typeof data !== "object") return out;
    // Older answer shape, kept for safety: {"scores": [...]}.
    const list = Array.isArray(data.scores) ? data.scores : null;
    videos.forEach((video, i) => {
      const score = Number(list ? list[i] : data[key(i)]);
      if (data[key(i)] == null && !list) return;
      if (!Number.isFinite(score)) return;
      out[video.id] = { score: Math.max(0, Math.min(10, Math.round(score))) };
    });
    return out;
  }

  function shouldHide(verdict, strictness) {
    if (!verdict) return false;
    const level = STRICTNESS[strictness] || STRICTNESS.balanced;
    return verdict.score < level.threshold;
  }

  const api = {
    DEFAULT_MODEL,
    OLLAMA_URL,
    STRICTNESS,
    SYSTEM_PROMPT,
    buildRequest,
    parseResponse,
    shouldHide,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT_FILTER = api;
})(globalThis);
