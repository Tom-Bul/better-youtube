// The AI filter's brain: the prompt we send to the local model, and how we
// read its answer. Shared by the background script and the tests.

(function (root) {
  const DEFAULT_MODEL = "qwen3.5:4b";
  const OLLAMA_URL = "http://localhost:11434";

  // A video is hidden when its score is below the threshold for the
  // chosen strictness. Scores run from 0 (pure junk) to 10 (life-changing).
  const STRICTNESS = {
    lenient: { label: "Lenient: only obvious junk", threshold: 2 },
    balanced: { label: "Balanced", threshold: 4 },
    strict: { label: "Strict: only clearly worthwhile videos", threshold: 6 },
  };

  const SYSTEM_PROMPT = `You review YouTube videos for one person who wants YouTube to help them grow, not to keep them hooked.
Think of a wise mentor who wants the best for them: not only what is comfortable, but what makes their life better.

For each video you get its title and channel. Give it a score from 0 to 10:
- 0-2 junk: brainrot, rage-bait, outrage politics, drama and gossip, clickbait, pranks, mindless compilations, "reacts", gambling, sensationalism, content built only to be addictive.
- 3-5 neutral: harmless entertainment, music, news without outrage, light hobby content.
- 6-10 growth: teaches a skill, deepens understanding, serious craft, health and fitness done properly, thoughtful long-form conversation, philosophy, science, history, meaningful art.

Judge the substance the title promises, not the topic alone. A video about money can be junk ("I made $10k in 1 day!!") or growth ("How index funds work").
Shouting capitals, emoji storms, "you won't believe", "destroyed", "exposed" usually signal junk.
If you cannot tell, score 4.

Reply with JSON only: {"scores": [...]}, one integer per video, in the same order as the list.`;

  // Only numbers come back: every token the model writes costs time on a
  // laptop, so no explanations.
  function responseSchema(n) {
    return {
      type: "object",
      properties: {
        scores: {
          type: "array",
          items: { type: "integer", minimum: 0, maximum: 10 },
          minItems: n,
          maxItems: n,
        },
      },
      required: ["scores"],
    };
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
      (v, i) => `${i}. "${clean(v.title, 200)}" by ${clean(v.channel, 60) || "unknown channel"}`
    );
    return {
      model: model || DEFAULT_MODEL,
      stream: false,
      think: false,
      format: responseSchema(videos.length),
      keep_alive: "30m",
      // Cap the answer length: some models never stop when forced into JSON.
      options: { temperature: 0, num_predict: 4 * videos.length + 20 },
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: `Score these ${videos.length} videos:\n${lines.join("\n")}` },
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
    const scores = Array.isArray(data) ? data : data && data.scores;
    const out = {};
    if (!Array.isArray(scores)) return out;
    scores.forEach((raw, i) => {
      const score = Number(raw);
      if (!videos[i] || !Number.isFinite(score)) return;
      out[videos[i].id] = { score: Math.max(0, Math.min(10, Math.round(score))) };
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
