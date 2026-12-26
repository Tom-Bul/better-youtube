/* global BYT, BYT_ACCOUNT, BYT_LIBRARY, BYT_MUSICKIND */
// "Your home page": when switched on (settings.myHome), youtube.com's home
// shows shelves of the best videos the extension has already scored, plus
// a sortable library. YouTube's own feed stays underneath, filtered as
// usual, so every visit still brings in fresh videos to score.
// Data comes from the background's "library" message (see library.js).
//
// It's four files, loaded in this order (one until 2026-12-26):
//   home-base.js     what they share: settings, videos, small helpers
//   home-shelves.js  cards, the shelves of the home page, the library
//   home-video.js    search results, the video page, Go deeper
//   home.js          the bar on top, the Sprout switch, music, the start
// Each puts what the others use on BYT_HOME (the list at its end). What
// can change, like home.settings, is always read from there. A file takes
// from the ones before it by name, and asks the later ones as home.render().
const BYT_HOME = {};

(function (home) {
  const ROOT_ID = "byt-home";
  // Boot cover: on a refresh of your Sprout page, YouTube's own page would
  // show for a moment first. Settings load too late to know, so the last
  // known "Sprout page on" is kept in this site's localStorage and the
  // cover (home.css) goes up right away; it fades once the page is drawn,
  // and after 5 s at the latest.
  const BOOT_KEY = "byt-myhome";
  let bootTimer = 0;
  try {
    if (location.pathname === "/" && localStorage.getItem(BOOT_KEY) === "1") {
      document.documentElement.classList.add("byt-booting");
      bootTimer = setTimeout(bootDone, 5000);
    }
  } catch (e) {
    /* storage blocked: no cover, YouTube shows first as before */
  }
  function bootDone() {
    const html = document.documentElement;
    clearTimeout(bootTimer);
    if (!html.classList.contains("byt-booting") || html.classList.contains("byt-boot-done")) return;
    html.classList.add("byt-boot-done");
    setTimeout(() => html.classList.remove("byt-booting", "byt-boot-done"), 400);
  }
  function rememberHome(on) {
    try {
      localStorage.setItem(BOOT_KEY, on ? "1" : "0");
    } catch (e) {
      /* fine */
    }
  }
  function lastHome() {
    try {
      return localStorage.getItem(BOOT_KEY) === "1";
    } catch (e) {
      return false;
    }
  }
  home.settingsReady = false;
  const SHELVES = [
    { key: "learn", title: "Learn", note: "Understand how something works", test: (it) => kind(it) === "learn" },
    { key: "make", title: "Make", note: "See how it's done, and try it", test: (it) => kind(it) === "make" },
    { key: "think", title: "Think", note: "Ideas to chew on", test: (it) => kind(it) === "think" },
    { key: "news", title: "News", note: "What just happened", test: (it) => kind(it) === "news" },
    { key: "light", title: "Fun", note: "Films, games and comedy, for a break", test: (it) => kind(it) === "light" },
    { key: "music", title: "Music", note: "Songs, albums, mixes", test: (it) => isMusic(it) },
  ];
  // Music mode's shelves: by how long you'll listen.
  const MUSIC_SHELVES = [
    { key: "songs", title: "Songs", note: "Under 10 minutes", test: (it) => isMusic(it) && seconds(it) < 600, sort: (a, b) => (b.lastSeen || 0) - (a.lastSeen || 0) },
    { key: "mixes", title: "Mixes and albums", note: "Long listens", test: (it) => isMusic(it) && seconds(it) >= 600, sort: (a, b) => (b.lastSeen || 0) - (a.lastSeen || 0) },
  ];
  const FILTERS = [
    { key: "all", label: "All" },
    { key: "learn", label: "Learn", icon: "learn" },
    { key: "make", label: "Make", icon: "make" },
    { key: "think", label: "Think", icon: "think" },
    { key: "news", label: "News", icon: "news" },
    { key: "light", label: "Fun", icon: "light" },
    { key: "music", label: "Music", icon: "music" },
    { key: "liked", label: "Rated up" },
  ];
  const LENGTHS = [
    { key: "any", label: "Any length", test: () => true },
    { key: "short", label: "Under 10 min", test: (s) => s > 0 && s < 600 },
    { key: "mid", label: "10 to 30 min", test: (s) => s >= 600 && s <= 1800 },
    { key: "long", label: "Over 30 min", test: (s) => s > 1800 },
  ];
  const SORTS = [
    { key: "score", label: "Best first" },
    { key: "seen", label: "Recently seen" },
    { key: "long", label: "Longest first" },
    { key: "short", label: "Shortest first" },
  ];
  // "Show all" on these shelves opens the library on that shelf's videos,
  // with a chip of its own for as long as it's picked.
  const SHELF_FILTERS = [{ key: "goals", label: "For your goals" }, ...MUSIC_SHELVES.map((s) => ({ key: s.key, label: s.title }))];
  const PAGE = 48;
  // Each goal has its own colour, the same wherever it sits in the list
  // (Tom, 2026-12-23: with all goals open, colours repeated). The goals
  // are a fixed list (filter.js GOALS): 14 hues round the colour wheel,
  // strong for the goals most people have and soft for the rest, so no two
  // look alike. A theme outside the list gets a soft one from its name.
  const GOAL_HUES = {
    technology: [180, 1], philosophy: [77, 1], history: [26, 1], psychology: [309, 1], science: [129, 1], games: [0, 1],
    programming: [206, 1], "self-improvement": [51, 1], "politics & society": [334, 1], engineering: [231, 1],
    filmmaking: [283, 1], business: [103, 1], space: [257, 1], cooking: [154, 1],
    "art & design": [309, 0], maths: [257, 0], entertainment: [0, 0], "writing & books": [51, 0], nature: [129, 0],
    "health & fitness": [154, 0], money: [103, 0], "music making": [283, 0], languages: [206, 0], "crafts & diy": [26, 0],
    sports: [231, 0], travel: [180, 0], other: [140, -1],
  };
  function goalColor(name) {
    const key = String(name || "").toLowerCase();
    let hue = GOAL_HUES[key];
    if (!hue) {
      let hash = 0;
      for (const c of key) hash = (hash * 31 + c.codePointAt(0)) >>> 0;
      hue = [hash % 360, 0];
    }
    const [h, strong] = hue;
    return strong > 0 ? `hsl(${h} 80% 64%)` : strong === 0 ? `hsl(${h} 55% 80%)` : `hsl(${h} 8% 72%)`;
  }

  home.settings = BYT.withDefaults({});
  home.items = [];
  home.total = 0;
  // Goals: themes of the good videos, most shared first ({type:"themes"}).
  home.goals = [];
  home.allGoals = false; // "More" opened on the goals strip
  home.allSubs = false; // "More" opened on a goal's themes
  // Mine / Everyone: your own library, or the shared list (share.js).
  // The page renders `items` and `goals`; the two sources are swapped in.
  home.mine = { items: [], goals: [], total: 0 };
  home.everyone = { items: [], goals: [], people: 0, error: null, at: 0 };
  home.shareOk = false; // the shared list exists (shareStatus.available)
  home.loadedAt = 0;
  let loading = null;
  // View state lives for the tab, so going to a video and back keeps it.
  const state = Object.assign(
    { view: "home", source: "mine", filter: "all", goal: "", sub: "", artist: "", mkind: "", since: "any", timeBy: "shown", length: "any", sort: "score", hideWatched: true, search: "", shown: PAGE },
    JSON.parse(sessionStorage.getItem("byt-home") || "{}")
  );
  // A filter from before the categories changed (deep dives, gaming).
  if (![...FILTERS, ...SHELF_FILTERS].some((f) => f.key === state.filter)) state.filter = "all";
  const saveState = () => sessionStorage.setItem("byt-home", JSON.stringify({ ...state, shown: PAGE }));

  const isMusic = (it) => !!it.verdict && (it.verdict.music || it.verdict.kind === "music");
  // The music switch in the top bar decides whether music shows here too.
  const musicOk = (it) => (home.settings.musicMode === "hide" ? !isMusic(it) : home.settings.musicMode === "only" ? isMusic(it) : true);
  // Music mode (the switch on "only"): music has no goals, categories or
  // scores, so the page is laid out around artists instead, in purple.
  const musicOnly = () => home.settings.musicMode === "only";
  // "Hans Zimmer - Topic", "HansZimmerVEVO": the artist's name.
  const artistOf = (it) =>
    String(it.channel || "")
      .replace(/\s*-\s*Topic$/i, "")
      .replace(/VEVO$/, "")
      .trim();
  // "HansZimmerVEVO" and "Hans Zimmer" are one artist: compared without
  // spaces or case, shown by the name that has spaces.
  const artistKey = (it) => artistOf(it).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const artistNames = new Map();
  // Kind of music (musickind.js). Your own pick wins, and the other songs
  // from that channel that the rules can't place follow it. Then the quick
  // rules on the title and channel, then Scout's answer (item.musicKind),
  // then "other". A kind with a single song shows under "Everything else",
  // unless you picked it. Worked out once per list of items.
  home.mkFor = null;
  let mk = { kind: new Map(), count: new Map(), yours: new Set() };
  function mkBuild() {
    if (home.mkFor === home.items) return mk;
    home.mkFor = home.items;
    const MK = globalThis.BYT_MUSICKIND;
    const music = home.items.filter(isMusic);
    const rules = MK ? MK.musicKinds(music) : new Map();
    const picked = new Map(); // channel -> your kind
    const yours = new Set();
    for (const it of music) {
      const v = it.verdict || {};
      if (v.user && v.musicKind && v.musicKind !== "other") {
        yours.add(v.musicKind);
        if (it.channel) picked.set(String(it.channel).toLowerCase(), v.musicKind);
      }
    }
    const kind = new Map();
    const count = new Map();
    for (const it of music) {
      const v = it.verdict || {};
      const rule = rules.get(it.id);
      const k =
        v.user && v.musicKind
          ? v.musicKind
          : rule && rule.kind !== "other"
            ? rule.kind
            : picked.get(String(it.channel || "").toLowerCase()) || it.musicKind || "other";
      kind.set(it.id, k);
      if (!hiddenByYou(it)) count.set(k, (count.get(k) || 0) + 1);
    }
    mk = { kind, count, yours };
    return mk;
  }
  function mkOf(it) {
    const { kind, count, yours } = mkBuild();
    const k = kind.get(it.id) || "other";
    return k !== "other" && ((count.get(k) || 0) >= 2 || yours.has(k)) ? k : "other";
  }
  const hiddenByYou = (it) => !!it.verdict && (it.verdict.user === "hide" || it.verdict.user === "junk");
  const kind = (it) => (it.verdict && it.verdict.kind) || null;
  const score = (it) => (it.verdict && typeof it.verdict.score === "number" ? it.verdict.score : -1);
  const themesOf = (it) => (it.verdict && Array.isArray(it.verdict.themes) ? it.verdict.themes : []);
  // A video's broad goals (verdict.goals, e.g. "history") and specific
  // themes ("roman history"). Older data only has themes.
  const goalsOf = (it) => (it.verdict && Array.isArray(it.verdict.goals) ? it.verdict.goals : []);
  const subOf = (g) => (g && Array.isArray(g.sub) ? g.sub.filter((x) => x && x.theme) : []);
  // What the strip shows: most good videos first, ties in interest order.
  // Neither picking a goal nor the library's filters change the order.
  const byCount = (list) => list.map((x, i) => [x, i]).sort((a, b) => (b[0].videos || 0) - (a[0].videos || 0) || a[1] - b[1]).map(([x]) => x);
  // When the video came out (Tom, 2026-12-23): Any time / Today / 12 h /
  // 6 h. uploadedAt comes from YouTube's "5 hours ago", read when the video
  // was seen, so it's as exact as YouTube says it.
  const SINCE = [
    { key: "any", label: "Any time", words: "any time" },
    { key: "today", label: "Today", words: "today" },
    { key: "12h", label: "12 h", words: "the last 12 hours" },
    { key: "6h", label: "6 h", words: "the last 6 hours" },
  ];
  // "5 hours ago" was true when YouTube showed the video; count on from
  // uploadedAt so a video seen yesterday doesn't still say "5 hours ago".
  function agoText(it) {
    if (typeof it.uploadedAt !== "number" || !it.ageText || /streamed|premiered/i.test(it.ageText)) return it.ageText;
    const min = Math.max(1, Math.round((Date.now() - it.uploadedAt) / 60e3));
    const say = (n, w) => `${n} ${w}${n === 1 ? "" : "s"} ago`;
    if (min < 60) return say(min, "minute");
    if (min < 24 * 60) return say(Math.floor(min / 60), "hour");
    if (min < 7 * 24 * 60) return say(Math.floor(min / 1440), "day");
    return it.ageText;
  }
  const sinceOk = () => SINCE.some((x) => x.key === state.since);
  function sinceStart(since = state.since) {
    if (since === "today") {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      return d.getTime();
    }
    if (since === "12h") return Date.now() - 12 * 3600e3;
    if (since === "6h") return Date.now() - 6 * 3600e3;
    return 0;
  }
  // What the switch counts from (Tom picked "A · Word in front",
  // 2026-12-23): when YouTube last recommended you the video (its
  // home page or next to a video, not search), or when it came out (uploadedAt). Everyone's
  // list was never shown to you, so there it's always "Uploaded".
  const byShown = () => state.timeBy !== "uploaded" && !everyoneOn();
  function inTime(it) {
    if (!sinceOk() || state.since === "any") return true;
    const at = byShown() ? BYT_LIBRARY.lastShown(it) : it.uploadedAt;
    return typeof at === "number" && at >= sinceStart();
  }
  function onPick(it) {
    if (musicOnly()) return (!state.mkind || mkOf(it) === state.mkind) && (!state.artist || artistKey(it) === state.artist);
    if (!state.goal) return true;
    return broadGoal(it) === state.goal && (!state.sub || themesOf(it).includes(state.sub));
  }
  // The one goal a video belongs to: only good videos have one. A theme
  // picked under a goal means "this theme, in this goal". The numbers on the
  // goal cards and themes and the videos you get all come from here (Tom,
  // 2026-12-24: they often didn't agree).
  function broadGoal(it) {
    if (!BYT_LIBRARY.isGood(it.verdict)) return "";
    const goal = goalsOf(it)[0] || (everyoneOn() && themesOf(it)[0]) || "";
    return goal === "other" ? "" : goal;
  }
  // What the page shows apart from the goal, theme, kind of music or artist
  // you pick: the shelves have what you haven't watched yet.
  const onHomeView = (it) => inTime(it) && !hiddenByYou(it) && musicOk(it) && kind(it) !== "junk" && (musicOnly() || !isWatched(it));
  const viewTest = () => (state.view === "library" ? home.libraryTest() : onHomeView);
  // How many videos you'd get on each goal, and on each theme of the goal
  // you picked, in the view given.
  function goalCounts(test) {
    const byGoal = new Map();
    const byTheme = new Map();
    const add = (map, k) => map.set(k, (map.get(k) || 0) + 1);
    for (const it of home.items) {
      const goal = test(it) && broadGoal(it);
      if (!goal) continue;
      add(byGoal, goal);
      if (goal === state.goal) for (const t of new Set(themesOf(it))) if (t !== goal) add(byTheme, t);
    }
    return { goals: byGoal, themes: byTheme };
  }
  const seconds = (it) => it.durationSec || (it.watch && it.watch.durationSec) || 0;

  function watchedShare(it) {
    const w = it.watch;
    if (!w) return 0;
    const len = w.durationSec || it.durationSec;
    return len ? Math.min(1, (w.maxPos || 0) / len) : 0;
  }
  function isWatched(it) {
    if (!it.watch) return false;
    if (globalThis.BYT_LIBRARY && BYT_LIBRARY.isWatched) return BYT_LIBRARY.isWatched(it.watch);
    return !!it.watch.done || watchedShare(it) >= 0.9;
  }

  // Small element helper: h("div", { className: "x" }, child, "text").
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "dataset") Object.assign(el.dataset, v);
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      // aria-* and other dashed names are attributes, not properties.
      else if (k.includes("-")) {
        if (v != null && v !== false) el.setAttribute(k, String(v));
      }
      else if (v != null && v !== false) el[k] = v;
    }
    for (const c of children.flat()) if (c != null && c !== false) el.append(c);
    return el;
  }

  async function load(force) {
    if (loading) return loading;
    if (!force && Date.now() - home.loadedAt < 30000) return;
    loading = Promise.all([
      BYT_ACCOUNT.send({ type: "library", limit: 5000, fair: true }),
      BYT_ACCOUNT.send({ type: "themes" }).catch(() => null),
    ])
      .then(async ([answer, themes]) => {
        home.mine.items = (answer && (answer.items || answer.videos)) || [];
        home.mine.total = (answer && answer.total) || home.mine.items.length;
        home.mine.goals = (themes && Array.isArray(themes.themes) ? themes.themes : []).filter((g) => g && g.theme);
        await loadShared(force);
        useSource();
        if (state.goal && !home.goals.some((g) => g.theme === state.goal)) Object.assign(state, { goal: "", sub: "" });
        // The same for an artist: picked in another account, in this tab.
        if (state.artist && !home.items.some((it) => isMusic(it) && artistKey(it) === state.artist)) state.artist = "";
        if (state.mkind && !home.items.some((it) => isMusic(it) && mkOf(it) === state.mkind)) state.mkind = "";
        home.loadedAt = Date.now();
      })
      .catch(() => {
        home.items = [];
      })
      .finally(() => {
        loading = null;
      });
    return loading;
  }

  // The shared list, when there is one. Fails quietly: the switch just
  // stays hidden, or the Everyone side says it couldn't connect.
  async function loadShared(force) {
    const status = await BYT_ACCOUNT.send({ type: "shareStatus" }).catch(() => null);
    home.shareOk = !!(status && status.available);
    if (!home.shareOk) {
      state.source = "mine";
      return;
    }
    home.everyone.status = status;
    if (state.source !== "everyone") return; // the server is only asked once you look
    const answer = await BYT_ACCOUNT.send({ type: "sharedVideos", force: !!force }).catch(() => null);
    if (!answer) return;
    home.everyone.error = answer.ok ? null : answer.error || "offline";
    if (answer.ok || !home.everyone.at || answer.error === "not joined") {
      home.everyone.items = answer.items || [];
      home.everyone.people = answer.people || (status && status.people) || 0;
      home.everyone.goals = goalsFrom(home.everyone.items);
      home.everyone.at = Date.now();
    }
  }
  // Goals for the shared list, counted from the videos themselves (the
  // same shape as the "themes" answer: {theme, videos, sub:[…]}).
  function goalsFrom(list) {
    const map = new Map();
    for (const it of list) {
      const goal = goalsOf(it)[0] || themesOf(it)[0];
      if (!goal) continue;
      const g = map.get(goal) || { theme: goal, videos: 0, subs: new Map() };
      g.videos++;
      for (const t of themesOf(it)) if (t !== goal) g.subs.set(t, (g.subs.get(t) || 0) + 1);
      map.set(goal, g);
    }
    return [...map.values()].map((g) => ({ theme: g.theme, videos: g.videos, sub: [...g.subs].map(([theme, videos]) => ({ theme, videos })) }));
  }
  function useSource() {
    const from = home.shareOk && state.source === "everyone" ? home.everyone : home.mine;
    home.items = from.items;
    home.goals = from.goals;
    home.total = from === home.mine ? home.mine.total : from.items.length;
  }
  const everyoneOn = () => home.shareOk && state.source === "everyone";

  function icon(paths) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    for (const d of paths) {
      const p = document.createElementNS(NS, "path");
      p.setAttribute("d", d);
      svg.append(p);
    }
    return svg;
  }

  // For the other home files.
  Object.assign(home, {
    ROOT_ID, bootDone, rememberHome, lastHome, SHELVES, MUSIC_SHELVES, FILTERS, LENGTHS, SORTS,
    SHELF_FILTERS, PAGE, goalColor, state, saveState, isMusic, musicOk, musicOnly, artistOf,
    artistKey, artistNames, mkOf, hiddenByYou, kind, score, themesOf, goalsOf, subOf, byCount,
    SINCE, agoText, sinceOk, sinceStart, byShown, inTime, onPick, onHomeView, viewTest, goalCounts,
    seconds, watchedShare, isWatched, h, load, loadShared, useSource, everyoneOn, icon,
  });
})(BYT_HOME);
