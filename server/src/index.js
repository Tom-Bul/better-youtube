// Sprout's shared list. Four requests, all JSON:
//   GET  /v1/videos?after=<cursor>   everyone's good videos, best first
//   POST /v1/join    { token, code }     a Sprout may share from now on
//   POST /v1/scores  { token, videos }   up to 100 good videos (6+)
//   POST /v1/forget  { token }           delete all this Sprout sent
//
// A Sprout is known only by the hash of a random token it made itself. No
// names, accounts or addresses are stored, and the list never says who
// scored what.
import { cleanVideo, isToken, MAX_BATCH } from "./check.js";
export { Store } from "./store.js";

const PAGE = 500;
const MAX_BODY = 200_000;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};
const reply = (body, status = 200, headers = {}) =>
  Response.json(body, { status, headers: { ...CORS, "Cache-Control": "no-store", ...headers } });

async function sha256(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Compared as hashes, so how long it takes says nothing about the code.
async function rightCode(given, env) {
  const code = typeof env.JOIN_CODE === "string" ? env.JOIN_CODE.trim() : "";
  if (code.length < 12) return false; // not set up yet: nobody can join
  return typeof given === "string" && (await sha256(given.trim())) === (await sha256(code));
}

async function readBody(request) {
  if (Number(request.headers.get("Content-Length")) > MAX_BODY) return null;
  const body = await request.text();
  if (body.length > MAX_BODY) return null;
  try {
    const data = JSON.parse(body);
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

function cursor(value) {
  const m = /^(\d{1,2})\.([A-Za-z0-9_-]{11})$/.exec(value || "");
  return m ? { score: Number(m[1]), id: m[2] } : null;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);
    // Counted for a minute in Cloudflare's memory, not stored.
    if (env.LIMIT) {
      const { success } = await env.LIMIT.limit({ key: request.headers.get("CF-Connecting-IP") || "unknown" });
      if (!success) return reply({ error: "slow down" }, 429, { "Retry-After": "60" });
    }
    const store = env.STORE.get(env.STORE.idFromName("main"));

    if (request.method === "GET" && url.pathname === "/v1/videos") {
      const after = cursor(url.searchParams.get("after"));
      if (url.searchParams.has("after") && !after) return reply({ error: "bad cursor" }, 400);
      const { videos, more, people } = await store.best({ limit: PAGE, after });
      const last = videos.at(-1);
      return reply({ videos, people, next: more ? `${last.score}.${last.id}` : null });
    }
    if (request.method !== "POST") return reply({ error: "not found" }, 404);

    const body = await readBody(request);
    if (!body || !isToken(body.token)) return reply({ error: "bad request" }, 400);
    const sprout = await sha256(body.token);

    if (url.pathname === "/v1/join") {
      if (!(await rightCode(body.code, env))) return reply({ error: "wrong code" }, 403);
      await store.join(sprout);
      return reply({ ok: true });
    }
    if (url.pathname === "/v1/scores") {
      if (!Array.isArray(body.videos) || body.videos.length > MAX_BATCH) return reply({ error: "bad request" }, 400);
      const rows = body.videos.map((v) => cleanVideo(v)).filter(Boolean);
      const saved = await store.save(sprout, rows);
      return saved ? reply({ ok: true, saved: saved.length }) : reply({ error: "not joined" }, 403);
    }
    if (url.pathname === "/v1/forget") {
      return reply({ ok: true, removed: await store.forget(sprout) });
    }
    return reply({ error: "not found" }, 404);
  },
};
