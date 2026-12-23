// What the server accepts. Anything it doesn't know is dropped, so an old
// or broken Sprout can't store more than the fields listed here.

// Only good videos are shared: 6 and up, which only these kinds reach.
export const KINDS = {
  learn: [6, 10],
  make: [6, 10],
  think: [6, 10],
  deep: [7, 10], // from Sprouts before 0.28, stored as think or learn
};
// Where an old "deep dive" belongs now. The extension's filter.js sorts its
// own saved ones by the same goals.
export const THINK_GOALS = ["philosophy", "psychology", "self-improvement", "politics & society"];
const modernKind = (kind, goal) => (kind !== "deep" ? kind : THINK_GOALS.includes(goal) ? "think" : "learn");
export const GOALS = [
  "history", "science", "space", "nature", "technology", "programming", "engineering", "maths",
  "health & fitness", "psychology", "philosophy", "self-improvement", "business", "money",
  "politics & society", "art & design", "filmmaking", "music making", "writing & books", "languages",
  "cooking", "crafts & DIY", "games", "sports", "travel", "entertainment", "other",
];
export const MAX_BATCH = 100;
// The newest version of the scoring rules (PROMPT_VERSION in the extension's
// filter.js; raise both). A Sprout can't claim newer ones to win every time.
export const RULES = 3;

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const TOKEN = /^[a-f0-9]{64}$/;
export const isToken = (t) => typeof t === "string" && TOKEN.test(t);
export const isVideoId = (v) => typeof v === "string" && VIDEO_ID.test(v);
export const isChannel = (c) => typeof c === "string" && c.length > 0 && c.length <= 200;

// A friend's own code, such as K7QM-3XTR-9WPA-HC4N. No letters or digits that
// look alike, and typing it in small letters or without the lines is fine.
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export function makeCode() {
  let code = "";
  while (code.length < 16) {
    for (const b of crypto.getRandomValues(new Uint8Array(32))) {
      if (b < 248 && code.length < 16) code += LETTERS[b % 31]; // 248 = 8 * 31: every letter as likely
    }
  }
  return code.match(/.{4}/g).join("-");
}
export const plainCode = (c) => (typeof c === "string" ? c.slice(0, 100).toUpperCase().replace(/[^A-Z0-9]/g, "") : "");
const INVITE = /^[a-f0-9-]{36}$/;
export const isInvite = (i) => typeof i === "string" && INVITE.test(i);

// One line of plain text: no control or text-direction characters.
export function text(value, max) {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

const whole = (n, min, max) => (Number.isInteger(n) && n >= min && n <= max ? n : null);

// A video as a Sprout sends it -> a clean row, or null when it's unusable.
export function cleanVideo(v, now = Date.now()) {
  if (!v || typeof v !== "object" || typeof v.id !== "string" || !VIDEO_ID.test(v.id)) return null;
  // 1: Scout, the small model. 2: Sage, the bigger one.
  const level = whole(v.level, 1, 2) ?? 1;
  const rules = Math.min(whole(v.rules, 1, 1000) ?? 1, RULES);
  // This Sprout finds it isn't good (below 6).
  if (v.low === true) return { id: v.id, low: true, level, rules };
  const title = text(v.title, 200);
  const range = Object.hasOwn(KINDS, v.kind) ? KINDS[v.kind] : null;
  if (!title || !range) return null;
  const score = whole(v.score, range[0], range[1]);
  if (score === null) return null;
  const goal = GOALS.includes(v.goal) ? v.goal : null;
  const themes = (Array.isArray(v.themes) ? v.themes : []).map((t) => text(t, 40)).filter(Boolean).slice(0, 3);
  return {
    id: v.id,
    title,
    channel: text(v.channel, 100),
    seconds: whole(v.seconds, 1, 1e6),
    uploaded: whole(v.uploaded, 1.1e12, now + 864e5),
    score,
    kind: modernKind(v.kind, goal),
    quality: ["low", "mid", "high", "top"].includes(v.quality) ? v.quality : null,
    goal,
    themes: JSON.stringify(themes),
    model: text(v.model, 60),
    level,
    rules,
  };
}
