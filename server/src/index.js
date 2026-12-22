// Sprout's shared list. Four requests, all JSON:
//   POST /v1/join    { token, code }     a Sprout may read and share from now on.
//                                        The code is JOIN_CODE or a friend's own
//   POST /v1/videos  { token, after }    everyone's good videos, best first
//   POST /v1/scores  { token, videos }   up to 100 good videos (6+)
//   POST /v1/forget  { token }           delete all this Sprout sent
//
// /privacy says what is kept. And there's a page at /admin for whoever runs
// the list, to give friends a code and to take off videos and Sprouts. It
// needs the secret ADMIN_CODE:
//   POST /v1/admin/list    { code, after }        the videos and who shared them
//   POST /v1/admin/video   { code, id, removed }  take a video off, or put it back
//   POST /v1/admin/channel { code, id, removed }  the same for a channel, by name
//   POST /v1/admin/sprout  { code, id, removed }  the same for a Sprout
//   POST /v1/admin/invite  { code, name }         make a friend's code, shown once
//   POST /v1/admin/invite  { code, id, removed }  switch one off, or on again
//
// A Sprout is known only by the hash of a random token it made itself. No
// names, accounts or addresses are stored, and the list never says who
// scored what.
import { cleanVideo, isChannel, isInvite, isToken, isVideoId, makeCode, MAX_BATCH, plainCode, text } from "./check.js";
import adminPage from "./admin.html";
import privacyPage from "./privacy.html";
export { Store } from "./store.js";

const PAGE = 500;
const MAX_BODY = 200_000;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};
// The admin page's own answers: no other site may read them.
const adminReply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const reply = (body, status = 200, headers = {}) =>
  Response.json(body, { status, headers: { ...CORS, "Cache-Control": "no-store", ...headers } });

async function sha256(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Compared as hashes, so how long it takes says nothing about the code.
async function rightCode(given, secret, shortest = 12) {
  const code = typeof secret === "string" ? secret.trim() : "";
  if (code.length < shortest) return false; // not set up yet: nobody gets in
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

// Both pages are the same for everybody. The admin page holds nothing: the
// list only comes after the code. Titles come from strangers, so no script
// but its own runs.
function showPage(html) {
  const nonce = crypto.randomUUID();
  return new Response(html.replaceAll("{{nonce}}", nonce), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src https://i.ytimg.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
      "Cache-Control": "no-store",
    },
  });
}

async function page(store, after) {
  const { videos, more, people } = await store.best({ limit: PAGE, after });
  const last = videos.at(-1);
  return { videos, people, next: more ? `${last.score}.${last.id}` : null };
}

async function admin(action, body, env, store) {
  if (!body) return adminReply({ error: "bad request" }, 400);
  // People who only have the join code must not get in here.
  const same = typeof env.JOIN_CODE === "string" && typeof env.ADMIN_CODE === "string" && env.JOIN_CODE.trim() === env.ADMIN_CODE.trim();
  if (same || !(await rightCode(body.code, env.ADMIN_CODE, 16))) return adminReply({ error: "wrong code" }, 403);
  if (action === "list") {
    const after = cursor(body.after);
    if (body.after && !after) return adminReply({ error: "bad cursor" }, 400);
    const { videos, next } = await page(store, after);
    const by = await store.sharedBy(videos.map((v) => v.id));
    return adminReply({
      videos: videos.map((v, i) => ({ ...v, by: by[i] })),
      next,
      ...(after ? {} : await store.overview()),
    });
  }
  if (action === "invite" && body.removed === undefined) {
    const name = text(body.name, 40);
    if (!name) return adminReply({ error: "bad request" }, 400);
    const invite = makeCode();
    const id = crypto.randomUUID();
    if (!(await store.invite(id, name, await sha256(plainCode(invite))))) return adminReply({ error: "too many codes" }, 400);
    return adminReply({ ok: true, id, invite });
  }
  if (typeof body.removed !== "boolean") return adminReply({ error: "bad request" }, 400);
  if (action === "video" && isVideoId(body.id)) await store.removeVideo(body.id, body.removed);
  else if (action === "channel" && isChannel(body.id)) await store.removeChannel(body.id, body.removed);
  else if (action === "sprout" && isToken(body.id)) await store.removeSprout(body.id, body.removed);
  else if (action === "invite" && isInvite(body.id)) await store.switchInvite(body.id, body.removed);
  else return adminReply({ error: "bad request" }, 400);
  return adminReply({ ok: true });
}

const isAdmin = (url) => url.pathname.startsWith("/v1/admin/");

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      return await answer(request, env, url);
    } catch {
      // Mostly the free plan's daily limit. Sprouts try again by themselves.
      return (isAdmin(url) ? adminReply : reply)({ error: "busy" }, 503);
    }
  },
};

async function answer(request, env, url) {
  const forAdmin = isAdmin(url);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: forAdmin ? {} : CORS });
  // Counted for a minute in Cloudflare's memory, not stored.
  if (env.LIMIT) {
    const { success } = await env.LIMIT.limit({ key: request.headers.get("CF-Connecting-IP") || "unknown" });
    if (!success) return reply({ error: "slow down" }, 429, { "Retry-After": "60" });
  }
  if (request.method === "GET" && url.pathname === "/admin") return showPage(adminPage);
  if (request.method === "GET" && url.pathname === "/privacy") return showPage(privacyPage);
  const store = env.STORE.get(env.STORE.idFromName("main"));

  // How Sprout 0.26 reads the list, before reading needed joining. Goes
  // away once nobody uses 0.26 any more, and before anyone new joins.
  if (request.method === "GET" && url.pathname === "/v1/videos") {
    const after = cursor(url.searchParams.get("after"));
    if (url.searchParams.has("after") && !after) return reply({ error: "bad cursor" }, 400);
    return reply(await page(store, after));
  }
  if (request.method !== "POST") return reply({ error: "not found" }, 404);

  const body = await readBody(request);
  if (forAdmin) return admin(url.pathname.slice("/v1/admin/".length), body, env, store);
  if (!body || !isToken(body.token)) return reply({ error: "bad request" }, 400);
  const sprout = await sha256(body.token);

  if (url.pathname === "/v1/join") {
    const error = await store.join(sprout, (await rightCode(body.code, env.JOIN_CODE)) ? null : await sha256(plainCode(body.code)));
    return error ? reply({ error }, 403) : reply({ ok: true });
  }
  if (url.pathname === "/v1/videos") {
    if (!(await store.known(sprout))) return reply({ error: "not joined" }, 403);
    const after = cursor(body.after);
    if (body.after && !after) return reply({ error: "bad cursor" }, 400);
    return reply(await page(store, after));
  }
  if (url.pathname === "/v1/scores") {
    if (!Array.isArray(body.videos) || body.videos.length > MAX_BATCH) return reply({ error: "bad request" }, 400);
    const rows = body.videos.map((v) => cleanVideo(v)).filter(Boolean);
    const { saved, error } = await store.save(sprout, rows);
    if (error) return reply({ error }, error === "not joined" ? 403 : 429);
    return reply({ ok: true, saved });
  }
  if (url.pathname === "/v1/forget") {
    return reply({ ok: true, removed: await store.forget(sprout) });
  }
  return reply({ error: "not found" }, 404);
}
