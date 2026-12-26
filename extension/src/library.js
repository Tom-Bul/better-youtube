// The library: what we remember about every video YouTube has shown you,
// and what you watched. Everything stays in this browser's storage on your
// Mac. These are the pure helpers, shared by the background script (which
// stores records), the content scripts and the tests.
//
// Storage (storage.local):
//   lib:<id>   { id, title, channel, durationSec, durationText, views,
//                viewsText, ageText, uploadedAt, firstSeen, lastSeen,
//                seenCount, where: { home: n, ... }, lastWhere,
//                shown: { home: n, ... } public places only, see publicPlace }
//   watch:<id> { id, opens, firstOpened, lastOpened, maxPos, durationSec,
//                played, done, days: { "YYYY-MM-DD": seconds } }

(function (root) {
  const LIB = "lib:";
  const WATCH = "watch:";
  const libKey = (id) => `${LIB}${id}`;
  const watchKey = (id) => `${WATCH}${id}`;

  // Where a card was seen, from the page's path.
  function whereFromPath(path) {
    const p = String(path || "");
    if (p === "/" || p === "") return "home";
    if (p.startsWith("/watch")) return "sidebar";
    if (p.startsWith("/results")) return "search";
    if (p.startsWith("/feed/subscriptions")) return "subs";
    if (/^\/(@|channel\/|c\/|user\/)/.test(p)) return "channel";
    return "other";
  }

  // The public place a card is on right now ("home", "sidebar", "subs",
  // "channel"), or null. Only videos seen in one may ever be shared (see
  // share.js), so anything doubtful is null: your history, playlists such
  // as Watch later, search (a pasted link finds unlisted videos), a video
  // YouTube marks as partly watched, and pages YouTube keeps hidden in the
  // tab after you moved on, whose address is no longer the tab's.
  const SHARED_PAGES = { home: "home", subscriptions: "subs", channels: "channel" };
  function publicPlace(card, path) {
    const where = whereFromPath(path);
    if (!["home", "sidebar", "subs", "channel"].includes(where)) return null;
    if (card.closest("[hidden], ytd-playlist-panel-renderer, ytd-miniplayer")) return null;
    if (card.querySelector("ytd-thumbnail-overlay-resume-playback-renderer, yt-thumbnail-overlay-progress-bar-view-model")) return null;
    const page = card.closest("ytd-browse");
    if (where === "sidebar") return !page && card.closest("ytd-watch-flexy") ? where : null;
    return page && SHARED_PAGES[page.getAttribute("page-subtype")] === where ? where : null;
  }

  // A card on someone's channel page. By the page the card is in: YouTube
  // keeps the home page, hidden, while you look at a channel.
  function onChannelPage(card, path) {
    const page = card.closest("ytd-browse[page-subtype]");
    return page ? page.getAttribute("page-subtype") === "channels" : whereFromPath(path) === "channel";
  }

  function seconds(duration) {
    if (!duration) return null;
    const parts = String(duration).split(":").map(Number);
    if (!parts.length || parts.some((n) => !Number.isFinite(n))) return null;
    return parts.reduce((total, n) => total * 60 + n, 0);
  }

  // "1.2M views", "954K", "12,345 views", "No views" -> number or null.
  function parseViews(meta) {
    const text = String(meta || "");
    if (/\bno views\b/i.test(text)) return 0;
    const m = text.match(/(\d[\d.,]*)\s*([KMB])?\s*(?:views?|watching)\b/i) || text.match(/^\s*(\d[\d.,]*)\s*([KMB])\b/i);
    if (!m) return null;
    const base = Number(m[1].replace(/,/g, ""));
    if (!Number.isFinite(base)) return null;
    const mult = { K: 1e3, M: 1e6, B: 1e9 }[(m[2] || "").toUpperCase()] || 1;
    return Math.round(base * mult);
  }

  const UNIT = {
    s: 1e3, sec: 1e3, second: 1e3,
    min: 6e4, minute: 6e4,
    h: 3.6e6, hr: 3.6e6, hour: 3.6e6,
    d: 8.64e7, day: 8.64e7,
    w: 6.048e8, wk: 6.048e8, week: 6.048e8,
    mo: 2.592e9, month: 2.592e9,
    y: 3.1536e10, yr: 3.1536e10, year: 3.1536e10,
  };
  // "3 days ago", "4d ago", "8mo ago", "Streamed 2 weeks ago" ->
  // { text, ms, per } where ms is how long ago at least (YouTube rounds
  // down) and per the unit it was said in, or null.
  function parseAge(meta) {
    const m = String(meta || "").match(/(\d+)\s*(seconds?|sec|minutes?|min|hours?|hrs?|h|days?|d|weeks?|wks?|w|months?|mo|years?|yrs?|y)\s+ago/i);
    if (!m) return null;
    const unit = m[2].toLowerCase().replace(/s$/, "");
    const per = UNIT[unit];
    if (!per) return null;
    return { text: m[0], ms: Number(m[1]) * per, per };
  }

  // Each sighting says the video came out at now - ms or up to one unit
  // before that. So the earliest time any of them gave is the closest:
  // "1 day ago", 47 hours after an upload, doesn't undo an earlier "5 hours
  // ago". Only when the two can't both be true is the new one taken.
  function uploadTime(before, age, now) {
    const latest = now - age.ms;
    if (!Number.isFinite(before) || before >= latest) return latest;
    const earliest = latest - age.per - age.ms * 0.1 - 3.6e6; // months and years aren't exact
    return before < earliest ? latest : before;
  }

  // When YouTube last put the video in front of you by itself: on its home
  // page or next to a video, not because you searched or opened a channel.
  // Records from before 0.36 only know when and where it was last seen.
  const RECOMMENDED = new Set(["home", "sidebar"]);
  const lastShown = (rec) => (rec && (rec.lastShown || (RECOMMENDED.has(rec.lastWhere) && rec.lastSeen))) || null;

  // Merges one sighting of a card into its record.
  function mergeSeen(record, video, where, now = Date.now()) {
    const r = record ? { ...record, where: { ...(record.where || {}) } } : { id: video.id, firstSeen: now, seenCount: 0, where: {} };
    const meta = video.meta || "";
    const views = parseViews(meta);
    const age = parseAge(meta);
    if (video.title) r.title = video.title;
    if (video.channel) r.channel = video.channel;
    if (video.duration) {
      r.durationText = video.duration;
      r.durationSec = seconds(video.duration);
    }
    if (views !== null) {
      r.views = views;
      const m = meta.match(/[^,]*\d[^,]*(views?|watching)[^,]*/i);
      r.viewsText = m ? m[0].trim() : r.viewsText;
    }
    if (age) {
      r.ageText = age.text;
      r.uploadedAt = uploadTime(r.uploadedAt, age, now);
    }
    const shownBefore = lastShown(record);
    if (RECOMMENDED.has(where)) r.lastShown = now;
    else if (shownBefore) r.lastShown = shownBefore;
    r.lastSeen = now;
    r.seenCount = (r.seenCount || 0) + 1;
    r.where[where] = (r.where[where] || 0) + 1;
    r.lastWhere = where;
    if (video.shownOn) r.shown = { ...(r.shown || {}), [video.shownOn]: ((r.shown || {})[video.shownOn] || 0) + 1 };
    return r;
  }

  const day = (ms) => new Date(ms).toISOString().slice(0, 10);

  // Merges one watch-page report: { pos, duration, played, opened }.
  function mergeWatch(record, report, now = Date.now()) {
    const r = record ? { ...record, days: { ...(record.days || {}) } } : { id: report.id, opens: 0, maxPos: 0, played: 0, days: {} };
    if (report.opened) {
      r.opens = (r.opens || 0) + 1;
      r.firstOpened = r.firstOpened || now;
      r.lastOpened = now;
    }
    if (Number.isFinite(report.duration) && report.duration > 0) r.durationSec = Math.round(report.duration);
    if (Number.isFinite(report.pos)) r.maxPos = Math.max(r.maxPos || 0, Math.round(report.pos));
    const played = Number.isFinite(report.played) ? Math.max(0, Math.min(report.played, 600)) : 0;
    if (played) {
      r.played = Math.round((r.played || 0) + played);
      const d = day(now);
      r.days[d] = Math.round((r.days[d] || 0) + played);
    }
    r.done = isWatched(r);
    return r;
  }

  // Watched: 80% of the video, or within a minute of the end.
  function isWatched(w) {
    if (!w || !w.durationSec) return false;
    return w.maxPos >= w.durationSec * 0.8 || w.durationSec - w.maxPos <= 60;
  }

  // Opened but dropped early (under 25%): worth offering again, once.
  function isAbandoned(w) {
    return !!w && w.opens > 0 && !isWatched(w) && w.durationSec > 0 && w.maxPos < w.durationSec * 0.25;
  }

  function watchedFraction(w) {
    if (!w || !w.durationSec) return 0;
    return Math.min(1, (w.maxPos || 0) / w.durationSec);
  }

  // Does a video fit what you typed (lowercase, no spaces around it)?
  const fits = (i, words) => `${i.title || ""} ${i.channel || ""}`.toLowerCase().includes(words);

  // Filters and sorts joined items ({ ...lib, verdict, watch }) for the
  // "library" message. opts: kinds, unwatchedOnly, minScore, sort
  // ("score" | "seen" | "length"), since (ms), search (words in the title or
  // channel), limit.
  function query(items, opts = {}) {
    let out = items;
    if (opts.since) out = out.filter((i) => (i.lastSeen || 0) >= opts.since);
    if (opts.search) out = out.filter((i) => fits(i, opts.search));
    if (Array.isArray(opts.kinds) && opts.kinds.length) {
      out = out.filter((i) => i.verdict && opts.kinds.includes(i.verdict.music ? "music" : i.verdict.kind));
    }
    if (opts.unwatchedOnly) out = out.filter((i) => !isWatched(i.watch));
    if (Number.isFinite(opts.minScore)) out = out.filter((i) => i.verdict && !i.verdict.music && i.verdict.score >= opts.minScore);
    const score = (i) => (i.verdict && !i.verdict.music ? i.verdict.score : -1);
    const sorters = {
      score: (a, b) => score(b) - score(a) || (b.lastSeen || 0) - (a.lastSeen || 0),
      seen: (a, b) => (b.lastSeen || 0) - (a.lastSeen || 0),
      length: (a, b) => (b.durationSec || 0) - (a.durationSec || 0) || score(b) - score(a),
    };
    out = [...out].sort(sorters[opts.sort] || sorters.score);
    const total = out.length;
    if (opts.limit && total > opts.limit) out = opts.fair ? fairShare(out, opts.limit) : out.slice(0, opts.limit);
    return { items: out, total };
  }

  // More videos than the Sprout page can hold: the best-scored alone would
  // push out all music and everything you opened with a lower score. So good
  // videos get three parts in five, music one, and the rest one, latest first.
  // What a part doesn't need goes to the others. Order as it was given.
  const PARTS = { good: 3, music: 1, rest: 1 };
  function fairShare(items, limit) {
    const groups = { good: [], music: [], rest: [] };
    const music = (v) => !!v && (v.music || v.kind === "music");
    for (const i of items) groups[music(i.verdict) ? "music" : isGood(i.verdict) ? "good" : "rest"].push(i);
    const yours = (i) => (i.watch || (i.verdict && i.verdict.user) ? 1 : 0);
    const latest = (a, b) => yours(b) - yours(a) || (b.lastSeen || 0) - (a.lastSeen || 0);
    groups.good.sort((a, b) => yours(b) - yours(a) || b.verdict.score - a.verdict.score || (b.lastSeen || 0) - (a.lastSeen || 0));
    groups.music.sort(latest);
    groups.rest.sort(latest);
    const keep = new Set();
    let left = limit;
    let open = Object.keys(PARTS);
    while (left > 0 && open.length) {
      const parts = open.reduce((n, g) => n + PARTS[g], 0);
      const room = left;
      for (const g of open) {
        const taken = groups[g].splice(0, Math.min(left, Math.ceil((room * PARTS[g]) / parts)));
        for (const i of taken) keep.add(i);
        left -= taken.length;
      }
      open = open.filter((g) => groups[g].length);
    }
    return items.filter((i) => keep.has(i));
  }

  // Subjects that can hurt when they turn up unasked: suicide, self-harm,
  // eating disorders. Such videos keep their score and stay in the library, in
  // search and on a goal you pick, but Sprout never offers them by itself: not
  // among the picks and shelves, not beside a video, not in a swap (found
  // beside philosophy videos, 2026-12-25).
  // "Take your life to the next level" is not one of them, "took his own life"
  // is.
  const TENDER = /\b(suicid(?!e squad)|self[- ]?(harm|injur)|kill(ing|ed|s)? (my|your|him|her|them)sel|(take|takes|taking|took|taken) (my|your|his|her|their) own li(fe|ves)|end(s|ed|ing)? (my|your|his|her|their) (own )?li(fe|ves)|anore(xi|ksj)|bulimi|(eating|binge.eating) disorder|zaburze(nia|ń) odżywiania|samob[oó]j|samookalecz|odebra\S* sobie życie)/i;
  const tender = (it) => TENDER.test([it && it.title, ...((it && it.verdict && it.verdict.themes) || [])].join(" | "));

  // The videos goals are made of: score 6+, or raised by you. Never music.
  function isGood(v) {
    if (!v || v.music || v.kind === "music" || v.kind === "junk" || v.user === "junk" || v.user === "hide") return false;
    return v.score >= 6 || v.user === "good" || v.user === "up";
  }

  // Goals for the home page, from the good videos (score 6+ or liked):
  // [{ theme: "history", weight, videos, ids, sub: [{ theme: "roman
  // history", weight, videos, ids }] }], biggest first. The top level is
  // the video's broad goal (verdict.goals); sub holds the specific themes
  // of full checks. Each video counts 1, plus 1 if you opened it, 2 if you
  // watched it and 2 if you liked it.
  function rankThemes(items) {
    const top = new Map();
    const add = (map, name, w, id) => {
      const e = map.get(name) || { theme: name, weight: 0, videos: 0, ids: [], subMap: new Map() };
      e.weight += w;
      e.videos += 1;
      e.ids.push(id);
      map.set(name, e);
      return e;
    };
    for (const i of items) {
      const v = i.verdict;
      if (!isGood(v)) continue;
      const liked = v.user === "good" || v.user === "up";
      const themes = Array.isArray(v.themes) ? v.themes : [];
      const goal = Array.isArray(v.goals) && v.goals[0];
      // Only broad goals make the top row; a video waits there until it
      // has one (the background gives older videos theirs). "other" isn't
      // a goal.
      if (!goal || goal === "other") continue;
      const w = 1 + (i.watch && i.watch.opens ? 1 : 0) + (isWatched(i.watch) ? 2 : 0) + (liked ? 2 : 0);
      const e = add(top, goal, w, i.id);
      for (const t of themes) if (t !== goal) add(e.subMap, t, w, i.id);
    }
    const sort = (list) => list.sort((a, b) => b.weight - a.weight || b.videos - a.videos || a.theme.localeCompare(b.theme));
    return sort(
      [...top.values()].map(({ subMap, ...e }) => ({
        ...e,
        sub: sort([...subMap.values()].map(({ subMap: _, ...x }) => x)),
      }))
    );
  }

  // Old videos are forgotten, or the library would grow without end (Tom said
  // yes, 2026-12-26). What you opened or marked, and what scored 6 or more,
  // always stays. Junk and news go 30 days after YouTube last showed them,
  // fun and music after 90. Their scores are kept, so junk stays hidden when
  // it comes back. Anything else (Learn, Make or Think under 6, or no score
  // yet) goes only when there's no room.
  // items: the joined videos of query(), with marked: true for what you
  // marked in a way the score doesn't show.
  const DAY_MS = 86400000;
  const FORGET_AFTER = { junk: 30, news: 30, light: 90, music: 90 };
  const stays = (i) => !!(i.watch || i.marked || (i.verdict && (i.verdict.user || i.verdict.score >= 6)));
  const seenAt = (i) => Math.max(i.lastSeen || 0, i.lastShown || 0);
  function oldVideos(items, now = Date.now()) {
    // Not when Sprout was hardly used lately. That's a clock that jumped
    // ahead, or the first days after a long break.
    const daysUsed = new Set(items.filter((i) => seenAt(i) <= now && now - seenAt(i) < 30 * DAY_MS).map((i) => day(seenAt(i))));
    if (daysUsed.size < 3) return [];
    return items.filter((i) => {
      const v = i.verdict;
      const after = v && !stays(i) && seenAt(i) && FORGET_AFTER[v.music ? "music" : v.kind];
      return !!after && now - seenAt(i) > after * DAY_MS;
    });
  }
  // The ones seen longest ago, once there are more than limit that may go.
  function overLimit(items, limit) {
    const loose = items.filter((i) => !stays(i)).sort((a, b) => seenAt(a) - seenAt(b));
    return loose.slice(0, Math.max(0, loose.length - limit));
  }

  const api = {
    rankThemes, isGood, tender, stays, oldVideos, overLimit, fits,
    LIB, WATCH, libKey, watchKey, whereFromPath, publicPlace, onChannelPage, seconds, parseViews, parseAge,
    mergeSeen, lastShown, mergeWatch, isWatched, isAbandoned, watchedFraction, query, day,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT_LIBRARY = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
