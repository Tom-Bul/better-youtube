/* global BYT_ACCOUNT, BYT, BYT_DEEPER, BYT_FILTER, BYT_LIBRARY, BYT_UI, browser */
// "Your home page": when switched on (settings.myHome), youtube.com's home
// shows shelves of the best videos the extension has already scored, plus
// a sortable library. YouTube's own feed stays underneath, filtered as
// usual, so every visit still brings in fresh videos to score.
// Data comes from the background's "library" message (see library.js).

(function () {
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
  let settingsReady = false;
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

  let settings = BYT.withDefaults({});
  let items = [];
  let total = 0;
  // Goals: themes of the good videos, most shared first ({type:"themes"}).
  let goals = [];
  let allGoals = false; // "More" opened on the goals strip
  let allSubs = false; // "More" opened on a goal's themes
  // Mine / Everyone: your own library, or the shared list (share.js).
  // The page renders `items` and `goals`; the two sources are swapped in.
  let mine = { items: [], goals: [], total: 0 };
  let everyone = { items: [], goals: [], people: 0, error: null, at: 0 };
  let shareOk = false; // the shared list exists (shareStatus.available)
  let loadedAt = 0;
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
  const musicOk = (it) => (settings.musicMode === "hide" ? !isMusic(it) : settings.musicMode === "only" ? isMusic(it) : true);
  // Music mode (the switch on "only"): music has no goals, categories or
  // scores, so the page is laid out around artists instead, in purple.
  const musicOnly = () => settings.musicMode === "only";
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
  let mkFor = null;
  let mk = { kind: new Map(), count: new Map(), yours: new Set() };
  function mkBuild() {
    if (mkFor === items) return mk;
    mkFor = items;
    const MK = globalThis.BYT_MUSICKIND;
    const music = items.filter(isMusic);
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
  const viewTest = () => (state.view === "library" ? libraryTest() : onHomeView);
  // How many videos you'd get on each goal, and on each theme of the goal
  // you picked, in the view given.
  function goalCounts(test) {
    const byGoal = new Map();
    const byTheme = new Map();
    const add = (map, k) => map.set(k, (map.get(k) || 0) + 1);
    for (const it of items) {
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
    if (!force && Date.now() - loadedAt < 30000) return;
    loading = Promise.all([
      BYT_ACCOUNT.send({ type: "library", limit: 5000, fair: true }),
      BYT_ACCOUNT.send({ type: "themes" }).catch(() => null),
    ])
      .then(async ([answer, themes]) => {
        mine.items = (answer && (answer.items || answer.videos)) || [];
        mine.total = (answer && answer.total) || mine.items.length;
        mine.goals = (themes && Array.isArray(themes.themes) ? themes.themes : []).filter((g) => g && g.theme);
        await loadShared(force);
        useSource();
        if (state.goal && !goals.some((g) => g.theme === state.goal)) Object.assign(state, { goal: "", sub: "" });
        // The same for an artist: picked in another account, in this tab.
        if (state.artist && !items.some((it) => isMusic(it) && artistKey(it) === state.artist)) state.artist = "";
        if (state.mkind && !items.some((it) => isMusic(it) && mkOf(it) === state.mkind)) state.mkind = "";
        loadedAt = Date.now();
      })
      .catch(() => {
        items = [];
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
    shareOk = !!(status && status.available);
    if (!shareOk) {
      state.source = "mine";
      return;
    }
    everyone.status = status;
    if (state.source !== "everyone") return; // the server is only asked once you look
    const answer = await BYT_ACCOUNT.send({ type: "sharedVideos", force: !!force }).catch(() => null);
    if (!answer) return;
    everyone.error = answer.ok ? null : answer.error || "offline";
    if (answer.ok || !everyone.at || answer.error === "not joined") {
      everyone.items = answer.items || [];
      everyone.people = answer.people || (status && status.people) || 0;
      everyone.goals = goalsFrom(everyone.items);
      everyone.at = Date.now();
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
    const from = shareOk && state.source === "everyone" ? everyone : mine;
    items = from.items;
    goals = from.goals;
    total = from === mine ? mine.total : from.items.length;
  }
  const everyoneOn = () => shareOk && state.source === "everyone";

  // ---------- Cards ----------
  // Who shared a video on the Everyone side. Nothing when it's only you.
  function sharedBy(it) {
    const others = (it.by || 1) - (it.sentByYou ? 1 : 0);
    if (it.sentByYou) return others > 0 ? `you and ${others} other${others === 1 ? "" : "s"}` : "";
    return others === 1 ? "from 1 other Sprout" : `${others} Sprouts`;
  }
  function card(it) {
    const href = `/watch?v=${encodeURIComponent(it.id)}`;
    const share = watchedShare(it);
    const thumb = h(
      "a",
      { className: "byt-home-thumb", href },
      h("img", {
        src: `https://i.ytimg.com/vi/${encodeURIComponent(it.id)}/mqdefault.jpg`,
        alt: "",
        loading: "lazy",
        onerror: (e) => e.target.remove(),
      }),
      it.durationText ? h("span", { className: "byt-home-time" }, it.durationText) : null,
      share > 0.02 ? h("span", { className: "byt-home-progress", style: `width:${Math.round(share * 100)}%` }) : null
    );
    // The channel's name gives way first, so a long one never hides how old
    // the video is (the Tester, 0.36.3); the rest gives way only after it.
    const rest = [it.viewsText, agoText(it)].filter(Boolean).join(" · ");
    const meta = [it.channel, rest].filter(Boolean).join(" · ");
    const who = everyoneOn() ? sharedBy(it) : "";
    const el = h(
      "div",
      {
        className: "byt-home-card",
        dataset: {
          bytHomeId: it.id,
          bytTitle: it.title || "",
          bytChannel: it.channel || "",
          bytVerdict: "keep",
          bytMusic: it.verdict && (it.verdict.music || it.verdict.kind === "music") ? "1" : "",
          bytScore: String(score(it)),
        },
      },
      thumb,
      h("a", { className: "byt-home-title", href, title: it.title || "" }, it.title || "Untitled video"),
      h(
        "div",
        { className: "byt-home-meta byt-home-meta-line", title: meta },
        // A few letters of a long name stay (home.css).
        it.channel ? h("span", { className: it.channel.length > 6 ? "byt-home-chan long" : "byt-home-chan" }, it.channel) : null,
        h(
          "span",
          { className: "byt-home-rest" },
          it.channel && rest ? ` · ${rest}` : rest,
          isWatched(it) ? h("span", { className: "byt-home-watched" }, " · watched") : null
        )
      ),
      who ? h("div", { className: "byt-home-meta byt-home-who" }, who) : null
    );
    if (it.verdict) BYT_UI.renderBadge(el, it.verdict);
    return el;
  }

  // ---------- Hover preview ----------
  // Rest the pointer on a thumbnail for a moment and it plays through
  // three frames YouTube saves from each video (a quarter, half and three
  // quarters in), cross-fading, with a small progress strip. Only still
  // pictures, one card at a time: no video player, so nothing counts as
  // watched and the Mac stays cool. A sharper set is used for the big card.
  const PREVIEW_DELAY = 450;
  const PREVIEW_STEP = 1100;
  let preview = null;
  function stopPreview() {
    if (!preview) return;
    clearTimeout(preview.start);
    clearInterval(preview.timer);
    preview.layer?.remove();
    preview.thumb.classList.remove("byt-previewing");
    preview = null;
  }
  function startPreview(thumb) {
    const cardEl = thumb.closest("[data-byt-home-id]");
    if (!cardEl) return;
    const id = cardEl.dataset.bytHomeId;
    const size = cardEl.classList.contains("big") ? "hq" : "mq";
    const frames = [1, 2, 3].map((n) => `https://i.ytimg.com/vi/${encodeURIComponent(id)}/${size}${n}.jpg`);
    const imgs = frames.map((src) => h("img", { src, alt: "", className: "byt-preview-frame", onerror: (e) => e.target.remove() }));
    const bars = frames.map(() => h("span", null));
    const layer = h("span", { className: "byt-preview", "aria-hidden": "true" }, imgs, h("span", { className: "byt-preview-steps" }, bars));
    thumb.append(layer);
    thumb.classList.add("byt-previewing");
    preview.layer = layer;
    let i = 0;
    const show = () => {
      const live = imgs.filter((x) => x.isConnected);
      if (!live.length) return stopPreview();
      imgs.forEach((x, n) => x.classList.toggle("on", n === i));
      bars.forEach((b, n) => b.classList.toggle("on", n <= i));
      i = (i + 1) % frames.length;
    };
    show();
    preview.timer = setInterval(show, PREVIEW_STEP);
  }
  document.addEventListener("mouseover", (e) => {
    const thumb = e.target.closest?.(`#${ROOT_ID} .byt-home-thumb`);
    if (preview && preview.thumb === thumb) return;
    stopPreview();
    if (!thumb) return;
    preview = { thumb, start: setTimeout(() => startPreview(thumb), PREVIEW_DELAY) };
  });
  document.addEventListener("visibilitychange", stopPreview);

  // −/+ and the ⋯ menu (ui.js) changed a verdict: keep our copy current.
  document.addEventListener("byt-verdict", (e) => {
    const { id, verdict } = e.detail || {};
    if (id && verdict && now.id === id && now.item) {
      now.item = { ...now.item, verdict };
      if (onWatch()) nextChips(); // its kind may be another one now
    }
    const it = items.find((x) => x.id === id);
    if (!it || !verdict) return;
    it.verdict = verdict;
    mkFor = null; // the kinds of music are worked out again, your pick may have changed them
    // Every copy of the video on the page shows the change at once…
    for (const other of document.querySelectorAll(`#${ROOT_ID} [data-byt-home-id="${CSS.escape(id)}"]`)) {
      BYT_UI.renderBadge(other, verdict);
    }
    // …and a moment later the shelves are rebuilt, so a video that no
    // longer fits a shelf (or is hidden) leaves it.
    clearTimeout(reshelve);
    reshelve = setTimeout(() => {
      if (document.querySelector(`#${ROOT_ID} .byt-menu`)) return; // a menu is open: wait
      render();
    }, 1200);
  });
  let reshelve = null;

  // ---------- Home view: shelves ----------
  function byBest(a, b) {
    return score(b) - score(a) || (b.lastSeen || 0) - (a.lastSeen || 0);
  }

  // As many goal tiles as fit in one row, up to six (home.css: as wide as
  // the name, at least 166 px, 10 px apart, "N more" after them), so the
  // last one never wraps onto a row of its own (the look over the whole
  // site, 2026-12-25: the sixth did at 1000 px). The name's width is
  // reckoned from its length. Counted again when the window changes size.
  let fitGoals = [];
  function goalsFit(list = fitGoals) {
    const root = document.getElementById(ROOT_ID);
    const room = (root ? root.clientWidth : Math.min(window.innerWidth, 2200)) - 48 - 90;
    let used = 0;
    let n = 0;
    for (const g of list.slice(0, 6)) {
      used += Math.max(166, 44 + 8.6 * cap(g.theme).length) + 10;
      if (used > room) break;
      n++;
    }
    return Math.max(2, n);
  }
  let fitN = 0;
  let fitTimer = 0;
  window.addEventListener(
    "resize",
    () => {
      clearTimeout(fitTimer);
      fitTimer = setTimeout(() => {
        if (fitN && goalsFit() !== fitN && document.getElementById(ROOT_ID) && !document.querySelector(`#${ROOT_ID} .byt-menu`)) render();
      }, 300);
    },
    { passive: true }
  );

  // One channel doesn't fill a row (the look over the whole site,
  // 2026-12-25: five Fun cards in a row from one channel's family, one
  // channel on four of five "For your goals"). Among the first five, one
  // video per channel; in the rest of the row, two. A channel's other
  // names count as the same ("X", "X 2", "X Gaming", "X Clips"). When too
  // few channels are left, the rest follow in order.
  const CHAN_TAIL = /(gaming|games|reacts?|clips|shorts|extra|plus|live|tv|podcast|official|channel|highlights|[0-9]+)$/;
  function chanKey(it) {
    let k = (it.channel || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    for (let i = 0; i < 2; i++) k = k.replace(CHAN_TAIL, "") || k;
    return k || `#${it.id}`;
  }
  const sameChan = (a, b) => a === b || (Math.min(a.length, b.length) >= 5 && (a.includes(b) || b.includes(a)));
  function spread(list, n) {
    const out = [];
    const later = [];
    const keys = [];
    for (const it of list) {
      if (out.length >= n) break;
      const k = chanKey(it);
      const seen = keys.filter((x) => sameChan(x, k)).length;
      if (seen >= (out.length < 5 ? 1 : 2)) {
        later.push(it);
        continue;
      }
      keys.push(k);
      out.push(it);
    }
    for (const it of later) {
      if (out.length >= n) break;
      out.push(it);
    }
    return out;
  }

  // used: ids already shown higher up, so a video usually sits in one shelf.
  function shelf(def, used = new Set()) {
    const list = items
      .filter((it) => onHomeView(it) && onPick(it) && def.test(it))
      .sort(def.sort || byBest);
    if (!list.length) return null;
    // Prefer videos not shown higher up, but a shelf never disappears or
    // shrinks to a few cards because of that: then repeats are fine.
    // Everyone's side shows the shared videos themselves, each once, not
    // just a row of examples: you came to see what's there.
    // The same for what you picked: each of its videos is there, once.
    const whole = !!(musicOnly() ? state.mkind || state.artist : state.goal);
    const open = whole || everyoneOn();
    // A row of examples leaves out what Sprout shouldn't bring up by itself.
    const offer = open ? list : list.filter((it) => !BYT_LIBRARY.tender(it));
    const fresh = offer.filter((it) => !used.has(it.id));
    let row = open ? fresh.slice(0, PAGE) : spread(fresh, 8);
    if (!open && row.length < Math.min(4, offer.length)) row = spread(offer, 8);
    if (!row.length) return null;
    for (const it of row) used.add(it.id);
    return h(
      "section",
      { className: "byt-home-shelf", dataset: { shelf: def.key } },
      h(
        "header",
        null,
        h("h2", null, def.title),
        h("span", { className: "byt-home-note" }, def.note),
        h(
          "button",
          {
            type: "button",
            className: "byt-home-link",
            onclick: () => {
              // Exactly these: what was typed or picked there before goes.
              const filter = [...FILTERS, ...SHELF_FILTERS].some((s) => s.key === def.key) ? def.key : "all";
              Object.assign(state, { view: "library", filter, length: "any", search: "", hideWatched: true, shown: PAGE });
              saveState();
              renderTop();
            },
          },
          `Show all ${list.length}`
        )
      ),
      h("div", { className: whole ? "byt-home-row open whole" : open ? "byt-home-row open" : "byt-home-row" }, row.map(card))
    );
  }

  // The first shelf: videos for your top goals, or everything on the goal
  // you picked. Ranked by how strongly their themes are your goals.
  function goalShelf() {
    if (state.goal) {
      return {
        key: "goal",
        title: cap(state.sub || state.goal),
        note: "Good videos you haven't watched yet, best first",
        test: () => true,
      };
    }
    if (!goals.length) return null;
    // How strongly a video belongs to your top goals: a broad goal and
    // every specific theme under it count with that goal's weight.
    const top = new Map();
    for (const g of goals.slice(0, 5)) {
      top.set(g.theme, g.weight);
      for (const x of subOf(g)) if (!top.has(x.theme)) top.set(x.theme, g.weight);
    }
    const pull = (it) => {
      let best = 0;
      for (const t of [...goalsOf(it), ...themesOf(it)]) best = Math.max(best, top.get(t) || 0);
      return best;
    };
    return {
      key: "goals",
      title: "For your goals",
      note: goals.slice(0, 3).map((g) => cap(g.theme)).join(", "),
      test: (it) => kind(it) !== "junk" && pull(it) > 0,
      sort: (a, b) => pull(b) - pull(a) || byBest(a, b),
    };
  }

  // "roman history" → "Roman history"; short ones like "ai" → "AI".
  const ACRONYMS = new Set(["ai", "ui", "ux", "vr", "ar", "us", "uk", "eu", "un", "uss", "nasa", "cpu", "gpu", "diy", "3d", "tv", "f1", "ww1", "ww2", "llm", "llms", "agi", "lgbt", "nba", "nfl", "mma", "rpg", "fps", "pc"]);
  const SMALL = new Set(["a", "an", "and", "as", "at", "by", "for", "in", "of", "on", "or", "the", "to", "vs", "with"]);
  // "thomas aquinas" → "Thomas Aquinas", "ai ethics" → "AI Ethics",
  // "future of technology" → "Future of Technology".
  const cap = (str) =>
    String(str)
      .split(/(\s+|-)/)
      .map((w, i) => {
        const low = w.toLowerCase();
        if (ACRONYMS.has(low)) return low.toUpperCase();
        if (i > 0 && SMALL.has(low)) return low;
        return w.charAt(0).toUpperCase() + w.slice(1);
      })
      .join("");

  // "Your goals": a row of theme chips. Picking one narrows every shelf
  // and the library to that goal; picking it again shows everything.
  // In music mode the goal cards are kinds of music (Tom picked them over
  // channel cards, 2026-12-23): Ambient, Jazz, Soundtracks... with what's
  // left over last, and a small row of the artists you come back to.
  const MK_COLORS = { ambient: "#8fe3ff", jazz: "#ffb38a", soundtracks: "#b48cff", classical: "#ffd98a", live: "#ff8fc8", focus: "#9be8b0", lofi: "#c7b2ff", electronic: "#7fe0d0", hiphop: "#7fb2ff", rock: "#ff9a8a" };
  function musicStrip() {
    const MK = globalThis.BYT_MUSICKIND;
    const music = items.filter((it) => isMusic(it) && !hiddenByYou(it) && inTime(it));
    if (!music.length || !MK) return null;
    const kinds = new Map();
    const artists = new Map();
    // What a click gives you: with an artist picked, a kind counts only that
    // artist's music, and the other way round.
    const kindsHere = new Map();
    const artistsHere = new Map();
    const add = (map, k) => map.set(k, (map.get(k) || 0) + 1);
    const test = viewTest();
    for (const it of music) {
      const k = mkOf(it);
      const key = artistKey(it);
      const here = test(it);
      add(kinds, k);
      if (here && (!state.artist || key === state.artist)) add(kindsHere, k);
      if (!key) continue;
      add(artists, key);
      if (here && (!state.mkind || k === state.mkind)) add(artistsHere, key);
      const name = artistOf(it);
      const had = artistNames.get(key);
      if (!had || name.split(" ").length > had.split(" ").length) artistNames.set(key, name);
    }
    const inOrder = (map, there, keep) =>
      [...map]
        .filter(([k, n]) => keep(k, n))
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([k]) => [k, there.get(k) || 0]);
    const shown = inOrder(kinds, kindsHere, (k) => k !== "other" && (kindsHere.has(k) || k === state.mkind));
    const rest = kindsHere.get("other") || 0;
    const back = inOrder(artists, artistsHere, (a, n) => a === state.artist || (n >= 3 && artistsHere.has(a)));
    const set = (patch) => {
      Object.assign(state, patch, { shown: PAGE });
      saveState();
      renderTop();
    };
    const pickKind = (k) => set({ mkind: state.mkind === k ? "" : k });
    const pickArtist = (a) => set({ artist: state.artist === a ? "" : a });
    const card = (k, n, name, extra) =>
      h(
        "button",
        {
          type: "button",
          className: `byt-home-goal${extra ? ` ${extra}` : ""}${state.mkind === k ? " on" : ""}`,
          "aria-pressed": state.mkind === k ? "true" : "false",
          style: `--byt-goal:${MK_COLORS[k] || "#b9a6d3"}`,
          onclick: () => pickKind(k),
        },
        name,
        h("span", { className: "byt-home-goal-n" }, `${n} song${n === 1 ? "" : "s"} and mixes`.replace("1 song and mixes", "1 song or mix"))
      );
    return h(
      "div",
      { className: "byt-home-goals music", role: "group", "aria-label": "Kinds of music" },
      h("span", { className: "byt-home-goals-label", title: "Sorted by the title and channel; Sprout's AI sorts the rest when your computer is idle." }, "Your kinds of music"),
      shown.map(([k, n]) => card(k, n, MK.nameOf(k))),
      rest || state.mkind === "other" ? card("other", rest, "Everything else", "rest") : null,
      state.mkind || state.artist ? h("button", { type: "button", className: "byt-home-link", onclick: () => set({ mkind: "", artist: "" }) }, "Clear") : null,
      back.length
        ? h(
            "div",
            { className: "byt-home-artists", role: "group", "aria-label": "Artists you come back to" },
            h("span", { className: "byt-home-goals-label" }, "Artists you come back to"),
            back.slice(0, 12).map(([a, n]) =>
              h(
                "button",
                { type: "button", className: `byt-home-artist${state.artist === a ? " on" : ""}`, "aria-pressed": state.artist === a ? "true" : "false", onclick: () => pickArtist(a) },
                artistNames.get(a) || a,
                h("em", null, String(n))
              )
            )
          )
        : null
    );
  }


  // The time switch, next to the goals' label.
  function sinceSwitch() {
    const now = sinceOk() ? state.since : "any";
    requestAnimationFrame(() => {
      const nav = document.querySelector(`#${ROOT_ID} .byt-home-since`);
      if (nav) BYT_UI.springThumb(nav, "home-since");
    });
    const nav = h(
      "nav",
      { className: "byt-home-since", "aria-label": byShown() ? "When YouTube showed you the video" : "When the video came out" },
      SINCE.map((x) =>
        h(
          "button",
          {
            type: "button",
            className: `byt-home-tab${now === x.key ? " on" : ""}`,
            "aria-pressed": String(now === x.key),
            title: x.key === "any" ? "Videos from any time" : `Videos ${byShown() ? "YouTube showed you" : "that came out"} ${x.key === "today" ? "today" : `in ${x.words}`}`,
            onclick: () => {
              if (now === x.key) return;
              Object.assign(state, { since: x.key, shown: PAGE });
              saveState();
              renderTop();
            },
          },
          x.label
        )
      )
    );
    if (everyoneOn()) return nav;
    return h("div", { className: "byt-home-since-wrap" }, timeByWord(), nav);
  }
  // The word in front of the switch: click it to pick what the time means.
  const TIME_BY = [
    { key: "shown", label: "Shown to you", note: "When YouTube last put it in front of you" },
    { key: "uploaded", label: "Uploaded", note: "When the video came out" },
  ];
  function timeByWord() {
    const now = byShown() ? "shown" : "uploaded";
    const wrap = h("span", { className: "byt-home-timeby" });
    const close = () => {
      wrap.classList.remove("open");
      document.removeEventListener("pointerdown", outside, true);
    };
    const outside = (e) => {
      if (!wrap.contains(e.target)) close();
    };
    wrap.append(
      h(
        "button",
        {
          type: "button",
          className: "byt-home-timeby-word",
          "aria-haspopup": "menu",
          title: "What the time means. Click to change it.",
          onclick: () => {
            if (wrap.classList.toggle("open")) document.addEventListener("pointerdown", outside, true);
            else close();
          },
        },
        TIME_BY.find((x) => x.key === now).label,
        h("span", { className: "byt-home-timeby-arrows", "aria-hidden": "true" }, "⇅")
      ),
      h(
        "div",
        { className: "byt-home-timeby-menu", role: "menu" },
        TIME_BY.map((x) =>
          h(
            "button",
            {
              type: "button",
              role: "menuitemradio",
              "aria-checked": String(now === x.key),
              className: now === x.key ? "on" : "",
              onclick: () => {
                close();
                if (now === x.key) return;
                Object.assign(state, { timeBy: x.key, shown: PAGE });
                saveState();
                renderTop();
              },
            },
            x.label,
            h("small", null, x.note)
          )
        )
      )
    );
    return wrap;
  }
  const sinceOf = () => SINCE.find((x) => x.key === state.since) || SINCE[0];
  // "shown to you today", "uploaded in the last 6 hours"
  const timePhrase = () => `${byShown() ? "shown to you" : "uploaded"} ${state.since === "today" ? "today" : `in ${sinceOf().words}`}`;
  const timeWords = () => (state.since === "any" || !sinceOk() ? "" : ` ${timePhrase()}`);
  // The next wider window, for "Show today instead". Before noon "today" is
  // shorter than 12 hours, and before six shorter than 6.
  function wider() {
    const start = sinceStart();
    return SINCE.filter((x) => sinceStart(x.key) < start).sort((a, b) => sinceStart(b.key) - sinceStart(a.key))[0] || SINCE[0];
  }
  function goalStrip() {
    if (musicOnly()) return everyoneOn() ? null : musicStrip();
    if (!goals.length) {
      // Everyone's side with nothing in it: the empty message below says it all.
      if (everyoneOn()) return null;
      return h(
        "div",
        { className: "byt-home-goals empty" },
        h("span", { className: "byt-home-goals-label" }, everyoneOn() ? "Goals" : "Your goals"),
        h("span", { className: "byt-home-note" }, "They appear here once the AI has checked a few good videos in full.")
      );
    }
    const pick = (theme) => {
      Object.assign(state, { goal: state.goal === theme ? "" : theme, sub: "", shown: PAGE });
      allSubs = false;
      saveState();
      renderTop();
    };
    const pickSub = (theme) => {
      Object.assign(state, { sub: state.sub === theme ? "" : theme, shown: PAGE });
      saveState();
      renderTop();
    };
    // The goal you picked opens a second row: its specific themes.
    // Themes with a single video stay saved but only show once a second
    // video joins them (the one you picked always shows).
    const usual = goalCounts((it) => !hiddenByYou(it) && !isWatched(it));
    const here = goalCounts(viewTest());
    const n = (map, k) => map.get(k) || 0;
    const subs = byCount([...usual.themes].map(([theme, videos]) => ({ theme, videos })).concat(state.sub && !usual.themes.has(state.sub) ? [{ theme: state.sub, videos: 0 }] : []))
      .filter((x) => x.theme === state.sub || (x.videos >= 2 && n(here.themes, x.theme) > 0));
    const SUB_SHOW = 8;
    if (state.sub && subs.findIndex((x) => x.theme === state.sub) >= SUB_SHOW) allSubs = true;
    const subsShown = allSubs ? subs : subs.slice(0, SUB_SHOW);
    const subRow =
      state.goal && subs.length > 0
        ? h(
            "div",
            { className: "byt-home-subgoals", role: "group", "aria-label": `Narrow ${state.goal}` },
            subsShown.map((x) =>
              h(
                "button",
                {
                  type: "button",
                  className: `byt-home-goal small${state.sub === x.theme ? " on" : ""}`,
                  "aria-pressed": state.sub === x.theme ? "true" : "false",
                  onclick: () => pickSub(x.theme),
                },
                cap(x.theme),
                h("span", { className: "byt-home-goal-n" }, String(n(here.themes, x.theme)))
              )
            ),
            subs.length > SUB_SHOW
              ? h(
                  "button",
                  {
                    type: "button",
                    className: "byt-home-link",
                    onclick: () => {
                      allSubs = !allSubs;
                      render();
                    },
                  },
                  allSubs ? "Fewer" : `${subs.length - SUB_SHOW} more`
                )
              : null
          )
        : null;
    // A goal with nothing left to see (all watched) waits until there is.
    const sorted = byCount(goals.map((g) => ({ ...g, videos: n(usual.goals, g.theme) }))).filter((g) => g.videos || n(here.goals, g.theme) || g.theme === state.goal);
    fitGoals = sorted;
    const SHOW = (fitN = goalsFit());
    // The goal you picked is always there, even when it isn't in the first six.
    const first = sorted.filter((g, i) => i < SHOW || g.theme === state.goal);
    const shown = allGoals ? sorted : first;
    const more = sorted.length - first.length;
    return h(
      "div",
      { className: "byt-home-goals", role: "group", "aria-label": "Your goals" },
      h("span", { className: "byt-home-goals-label", title: everyoneOn() ? "What everyone's good videos are about." : "Themes shared by the videos you rated well, opened and watched. The more they share, the higher they rank." }, everyoneOn() ? "Goals" : "Your goals"),
      shown.map((g) => ({ ...g, videos: n(here.goals, g.theme) })).map((g) =>
        h(
          "button",
          {
            type: "button",
            className: `byt-home-goal${state.goal === g.theme ? " on" : ""}${g.videos ? "" : " none"}`,
            "aria-pressed": state.goal === g.theme ? "true" : "false",
            title: `${g.videos} good video${g.videos === 1 ? "" : "s"} on ${g.theme}${timeWords()}${state.view === "library" && !state.hideWatched ? "" : " that you haven't watched yet"}`,
            // Each goal keeps its own colour (Aurora look, home.css).
            style: `--byt-goal:${goalColor(g.theme)}`,
            onclick: () => pick(g.theme),
          },
          cap(g.theme),
          h("span", { className: "byt-home-goal-n" }, `${g.videos} good video${g.videos === 1 ? "" : "s"}`)
        )
      ),
      more > 0
        ? h(
            "button",
            {
              type: "button",
              className: "byt-home-link",
              onclick: () => {
                allGoals = !allGoals;
                render();
              },
            },
            allGoals ? "Fewer" : `${more} more`
          )
        : null,
      state.goal ? h("button", { type: "button", className: "byt-home-link", onclick: () => pick(state.goal) }, "Clear") : null,
      subRow
    );
  }

  // "Top picks": the five best videos for you right now, the best one
  // big (Aurora look). They're not repeated in the shelves below.
  // Same score: Sage's checked scores first, then Scout's, then quick
  // guesses, so the big spot goes to a score the AI really checked.
  const sure = (it) => {
    const v = it.verdict || {};
    return score(it) * 10 + (v.refined ? 2 : v.quick || v.rule ? 0 : 1);
  };
  // Top picks are drawn at random once per page load (so a refresh
  // brings a new set, but nothing shuffles while you look) from videos
  // that are still top quality: 8 and up as checked by the AI, or 7 and
  // up that you rated up, not watched yet. Higher scores are a bit more likely, the
  // last set is avoided when there are enough others, and goals are
  // mixed so it isn't five of the same.
  let drawn = null; // { key, ids }
  const LAST_PICKS = "byt-last-picks";
  const checked = (it) => {
    const v = it.verdict || {};
    if (v.user === "up" || v.user === "good") return score(it) >= 7;
    return !v.quick && !v.rule && score(it) >= 8;
  };
  function drawPicks() {
    const ok = (it) => onHomeView(it) && onPick(it) && !BYT_LIBRARY.tender(it);
    const key = `${state.source}|${state.goal}|${state.sub}|${state.artist}|${state.mkind}|${state.since}|${byShown()}|${settings.musicMode}`;
    if (drawn && drawn.key === key) {
      const kept = drawn.ids.map((id) => items.find((it) => it.id === id)).filter((it) => it && ok(it));
      if (kept.length >= Math.min(3, drawn.ids.length)) return kept;
    }
    // Music has no scores: five at random, a new set each visit.
    if (musicOnly()) {
      const pool = items.filter(ok);
      const list = [];
      while (list.length < 5 && pool.length) list.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
      drawn = { key, ids: list.map((it) => it.id) };
      return list;
    }
    let pool = items.filter((it) => ok(it) && checked(it));
    // Too few top videos (early days, or a small goal): best first, as before.
    if (pool.length < 7) {
      const list = items.filter(ok).sort((a, b) => sure(b) - sure(a) || byBest(a, b)).slice(0, 5);
      drawn = { key, ids: list.map((it) => it.id) };
      return list;
    }
    let last = [];
    try {
      last = JSON.parse(localStorage.getItem(LAST_PICKS) || "[]");
    } catch (e) {
      last = [];
    }
    const lastSet = new Set(last);
    if (pool.filter((it) => !lastSet.has(it.id)).length >= 5) pool = pool.filter((it) => !lastSet.has(it.id));
    const goalOf = (it) => goalsOf(it)[0] || themesOf(it)[0] || "";
    const chosen = [];
    const goalCount = new Map();
    // And mostly not two from one channel (see spread).
    const sameChanCount = (it) => chosen.filter((c) => sameChan(chanKey(c), chanKey(it))).length;
    while (chosen.length < 5 && pool.length) {
      const weights = pool.map((it) => {
        const base = Math.pow(Math.max(1, score(it) - 6), 2) * (it.verdict && it.verdict.refined ? 1.3 : 1);
        return base * Math.pow(0.35, goalCount.get(goalOf(it)) || 0) * Math.pow(0.1, sameChanCount(it));
      });
      let r = Math.random() * weights.reduce((x, y) => x + y, 0);
      let i = 0;
      while (i < pool.length - 1 && (r -= weights[i]) > 0) i++;
      const it = pool.splice(i, 1)[0];
      chosen.push(it);
      goalCount.set(goalOf(it), (goalCount.get(goalOf(it)) || 0) + 1);
    }
    // The surest of the five gets the big spot.
    chosen.sort((a, b) => sure(b) - sure(a) || byBest(a, b));
    drawn = { key, ids: chosen.map((it) => it.id) };
    try {
      localStorage.setItem(LAST_PICKS, JSON.stringify(drawn.ids));
    } catch (e) {
      /* private mode: fine */
    }
    return chosen;
  }

  // Sharper pictures for the picks. The big one is shown about 850 px wide,
  // twice that on a sharp screen, so the 480 px picture looked blurry (the
  // look over the whole site, 2026-12-25): it gets YouTube's largest one
  // there is, swapped in once loaded. Not every video has the large sizes;
  // where one is missing YouTube sends a 120 px stand-in, which is skipped.
  // The page is built anew on every change, so the picture that worked is
  // remembered per video and used straight away the next time ("" = none).
  const BIG_PICS = ["maxresdefault", "hq720", "sddefault"];
  const bigPic = new Map();
  function sharpen(el, id, big) {
    const img = el.querySelector(".byt-home-thumb img");
    if (!img) return;
    img.src = img.src.replace("/mqdefault.jpg", "/hqdefault.jpg");
    if (!big) return;
    if (bigPic.has(id)) {
      if (bigPic.get(id)) img.src = bigPic.get(id);
      return;
    }
    const tryPic = (i) => {
      if (i >= BIG_PICS.length) return bigPic.set(id, "");
      const pic = new Image();
      pic.onload = () => {
        if (pic.naturalWidth < 640) return tryPic(i + 1);
        bigPic.set(id, pic.src);
        if (img.isConnected) img.src = pic.src;
        else document.querySelector(`#${ROOT_ID} .byt-home-card.big[data-byt-home-id="${CSS.escape(id)}"] .byt-home-thumb img`)?.setAttribute("src", pic.src);
      };
      pic.onerror = () => tryPic(i + 1);
      pic.src = `https://i.ytimg.com/vi/${encodeURIComponent(id)}/${BIG_PICS[i]}.jpg`;
    };
    tryPic(0);
  }

  function picks(used) {
    const list = drawPicks();
    if (list.length < 3) return null;
    for (const it of list) used.add(it.id);
    const big = card(list[0]);
    big.classList.add("big");
    sharpen(big, list[0].id, true);
    // Three: the two beside the big one show their whole picture with the
    // words below (Tom picked "B", 2026-12-24); four and five stay rows.
    return h(
      "section",
      { className: `byt-home-picks${list.length === 3 ? " n3" : ""}` },
      big,
      h(
        "div",
        { className: "byt-home-picks-side" },
        h(
          "div",
          { className: "byt-home-picks-side-in" },
          list.slice(1).map((it) => {
            // Title and meta side by side with the thumbnail.
            const el = card(it);
            sharpen(el, it.id, false);
            const text = h("div", { className: "byt-home-text" });
            for (const x of [...el.querySelectorAll(":scope > .byt-home-title, :scope > .byt-home-meta")]) text.append(x);
            el.querySelector(":scope > .byt-home-thumb").after(text);
            return el;
          })
        )
      )
    );
  }

  // A line above the shelves when the time switch leaves only a few videos.
  function sinceNote(n) {
    if (state.since === "any" || !sinceOk()) return null;
    const w = wider();
    const say = n ? `Only ${n} good video${n === 1 ? "" : "s"} ${timePhrase()}.` : `Nothing good ${timePhrase()} yet.`;
    return h(
      "div",
      { className: "byt-home-since-note" },
      h("span", null, say),
      h(
        "button",
        {
          type: "button",
          onclick: () => {
            Object.assign(state, { since: w.key, shown: PAGE });
            saveState();
            renderTop();
          },
        },
        w.key === "any" ? "Show any time" : `Show ${w.key === "today" ? "today" : w.words} instead`
      )
    );
  }
  function sinceCount() {
    return items.filter((it) => onHomeView(it) && (isMusic(it) || score(it) >= 6 || !!state.goal) && onPick(it)).length;
  }

  function homeView() {
    const first = goalShelf();
    const used = new Set();
    const top = picks(used);
    // A goal's videos sit together in one shelf, not again under Learn, Think…
    const shelves = (musicOnly() ? MUSIC_SHELVES : state.goal ? [first] : [first, ...SHELVES])
      .filter(Boolean)
      .map((def) => shelf(def, used))
      .filter(Boolean);
    // Up to five good videos can all sit in the picks, with no shelf left.
    const bare = !top && !shelves.length;
    if (musicOnly() && everyoneOn()) {
      return h(
        "div",
        { className: "byt-home-empty" },
        h("h2", null, "Music isn't shared"),
        h("p", null, "Only videos with a score go to everyone's list, and music never gets one. Your own music is under Mine.")
      );
    }
    // Only when the switch is what empties the page: a new library, or
    // Everyone before you joined, has its own message below.
    if (bare && state.since !== "any" && sinceOk() && items.some((it) => !hiddenByYou(it) && musicOk(it) && kind(it) !== "junk" && onPick(it))) return sinceNote(0);
    if (musicOnly() && bare) {
      return h(
        "div",
        { className: "byt-home-empty" },
        h("h2", null, state.artist || state.mkind ? "Nothing more here" : "No music here yet"),
        h("p", null, state.artist || state.mkind ? "Pick something else, or clear it." : "Music YouTube shows you lands here. Play something, or search for an artist.")
      );
    }
    if (everyoneOn() && bare && !state.goal) return everyoneEmpty();
    if (bare && state.goal) {
      return h("div", { className: "byt-home-empty" }, h("p", null, "Nothing left to watch on this goal yet. Pick another, or browse YouTube's feed below."));
    }
    if (bare) {
      return h(
        "div",
        { className: "byt-home-empty" },
        h("h2", null, "Your shelves fill up as you browse"),
        h(
          "p",
          null,
          "Every video YouTube shows you gets sorted and saved on your Mac. Scroll the feed below or search for something, and the best ones will appear here."
        )
      );
    }
    // Sharing stopped by itself: say so, or it looks as if nothing new comes.
    const st = everyone.status;
    const stopped = everyoneOn() && st && st.joined && !st.on && st.error === "permission taken back";
    // Early days: only you have shared so far.
    const early = stopped
      ? h(
          "div",
          { className: "byt-home-early" },
          h("span", { className: "byt-home-early-ic" }, BYT_UI.growSprout ? BYT_UI.growSprout() : sprout()),
          h(
            "span",
            null,
            h("b", null, "Your new videos aren't being shared"),
            h("span", null, "Firefox needs your OK again, which happens after an update. Click Sprout's icon in the toolbar and turn on “Share good videos”.")
          )
        )
      : everyoneOn() && onlyYou()
        ? h(
            "div",
            { className: "byt-home-early" },
            h("span", { className: "byt-home-early-ic" }, BYT_UI.growSprout ? BYT_UI.growSprout() : sprout()),
            h(
              "span",
              null,
              h("b", null, "You're the first one here"),
              h("span", null, "Everyone's picks grow as more people use Sprout. Until then this side shows your own shared videos.")
            )
          )
        : null;
    const few = state.since !== "any" && sinceOk() && state.since !== SINCE[0].key ? sinceCount() : 99;
    return h("div", null, early, few < 8 ? sinceNote(few) : null, top, shelves);
  }
  // Everyone's side with nothing on it: why, and what to do.
  function everyoneEmpty() {
    return h(
      "div",
      { className: "byt-home-empty" },
      h("h2", null, notJoined() ? "Join to see everyone's videos" : everyone.error ? "Everyone's videos didn't load" : sharing() ? "Videos are on their way" : "Nothing shared yet"),
      h("p", null, everyone.error ? sayError(everyone.error) : sharing() ? sayComing(everyone.status) : "Videos appear here once Sprouts start sharing. You can share yours in Sprout's panel.")
    );
  }
  const notJoined = () => everyone.error === "not joined";
  const onlyYou = () => everyone.people <= 1 && everyone.items.every((it) => it.sentByYou);
  const sharing = () => !!(everyone.status && everyone.status.on && everyone.status.joined);
  // Sharing is on, but nothing is on the list yet.
  function sayComing({ waiting, nextAt, checking }) {
    if (waiting && nextAt) {
      const at = new Date(nextAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      return `${waiting === 1 ? "1 of your videos is" : `${waiting} of your videos are`} ready and will be shared around ${at}. After that, you'll see ${waiting === 1 ? "it" : "them"} here.`;
    }
    if (checking) return "Your AI is giving your good videos a fair score first. The ones that pass will appear here.";
    return "Sharing is on. Good videos appear here after YouTube has shown them to you and your AI has checked them.";
  }
  // The shared list's short error codes, in words.
  function sayError(code) {
    return (
      {
        "not joined": "Type the join code you were given in Sprout's panel, under Share with everyone. Sharing your own videos is up to you.",
        offline: "Couldn't reach the shared list. Check your internet and try again in a bit.",
        "slow down": "Too many requests at once. It'll try again on its own in a few minutes.",
      }[code] || "Something went wrong reaching the shared list. It'll try again on its own."
    );
  }

  // ---------- Library view ----------
  // Library filter only (Tom rates to steer the scores, not to save
  // videos, so there's no shelf for it).
  const RATED_UP = { key: "liked", test: (it) => it.verdict && (it.verdict.user === "good" || it.verdict.user === "up") };
  // The library's own filters, without the goal or kind of music you picked.
  function libraryTest() {
    const own = musicOnly() ? [RATED_UP, ...MUSIC_SHELVES] : [...SHELVES, RATED_UP, state.goal ? null : goalShelf()];
    const def = own.find((s) => s && s.key === state.filter);
    const len = LENGTHS.find((l) => l.key === state.length) || LENGTHS[0];
    const q = state.search.trim().toLowerCase();
    return (it) =>
      kind(it) !== "junk" &&
      !hiddenByYou(it) &&
      musicOk(it) &&
      (!def || def.test(it)) &&
      inTime(it) &&
      len.test(seconds(it)) &&
      (musicOnly() || !state.hideWatched || !isWatched(it)) &&
      (!q || `${it.title || ""} ${it.channel || ""}`.toLowerCase().includes(q));
  }
  function filtered() {
    const test = libraryTest();
    const list = items.filter((it) => test(it) && onPick(it));
    const sorts = {
      score: byBest,
      seen: (a, b) => (b.lastSeen || 0) - (a.lastSeen || 0),
      long: (a, b) => seconds(b) - seconds(a),
      short: (a, b) => (seconds(a) || 1e9) - (seconds(b) || 1e9),
    };
    return list.sort((musicOnly() && state.sort === "score" ? sorts.seen : sorts[state.sort]) || byBest);
  }

  function select(options, value, onChange, label) {
    const el = h("select", { "aria-label": label, onchange: (e) => onChange(e.target.value) });
    el.setAttribute("aria-label", label);
    for (const o of options) el.append(h("option", { value: o.key, selected: o.key === value }, o.label));
    return el;
  }

  function libraryView() {
    const list = filtered();
    const chips = FILTERS.filter((f) => !musicOnly() || f.key === "all" || f.key === "liked");
    const extra = SHELF_FILTERS.find((f) => f.key === state.filter && (f.key === "goals" ? !musicOnly() && !state.goal && goals.length : musicOnly()));
    if (extra) chips.splice(1, 0, extra);
    const chipOn = chips.some((f) => f.key === state.filter) ? state.filter : "all";
    const update = (patch) => {
      Object.assign(state, patch, { shown: PAGE });
      saveState();
      if (Object.keys(patch).length) renderTop();
      else render(); // typing in the search box
    };
    const search = h("input", {
      type: "search",
      className: "byt-home-search",
      placeholder: everyoneOn() ? "Search everyone's videos" : "Search your library",
      value: state.search,
      oninput: (e) => {
        state.search = e.target.value;
        clearTimeout(search.timer);
        search.timer = setTimeout(() => {
          update({});
          const again = document.querySelector(".byt-home-search");
          if (again) {
            again.focus();
            again.setSelectionRange(again.value.length, again.value.length);
          }
        }, 250);
      },
    });
    return h(
      "div",
      { className: "byt-home-library" },
      h(
        "div",
        { className: "byt-home-chips", role: "radiogroup", "aria-label": "Kind" },
        chips.map((f) =>
          h(
            "button",
            {
              type: "button",
              className: `byt-home-chip${chipOn === f.key ? " on" : ""}`,
              onclick: () => update({ filter: f.key }),
            },
            f.icon && BYT_UI.iconChip ? BYT_UI.iconChip(f.icon) : null,
            f.label
          )
        )
      ),
      h(
        "div",
        { className: "byt-home-tools" },
        search,
        select(LENGTHS, state.length, (v) => update({ length: v }), "Length"),
        // Music has no scores, and you play songs again.
        musicOnly()
          ? select(SORTS.slice(1), state.sort === "score" ? "seen" : state.sort, (v) => update({ sort: v }), "Sort")
          : select(SORTS, state.sort, (v) => update({ sort: v }), "Sort"),
        musicOnly()
          ? null
          : h(
              "label",
              { className: "byt-home-check" },
              h("input", { type: "checkbox", checked: state.hideWatched, onchange: (e) => update({ hideWatched: e.target.checked }) }),
              " Hide watched"
            )
      ),
      h("p", { className: "byt-home-count" }, musicOnly()
          ? `${list.length} song${list.length === 1 ? "" : "s"} and mixes${state.mkind && globalThis.BYT_MUSICKIND ? ` · ${state.mkind === "other" ? "everything else" : BYT_MUSICKIND.nameOf(state.mkind)}` : ""}${state.artist ? ` by ${artistNames.get(state.artist) || state.artist}` : ""}`
          : `${list.length} of ${total} ${everyoneOn() ? "shared" : "saved"} videos${state.goal ? ` on ${state.sub || state.goal}` : ""}${timeWords()}`),
      list.length
        ? h("div", { className: "byt-home-grid" }, list.slice(0, state.shown).map(card))
        : everyoneOn() && !total
          ? everyoneEmpty()
          : state.since !== "any" && sinceOk()
            ? sinceNote(0)
            : h("div", { className: "byt-home-empty" }, h("p", null, "Nothing matches. Try another kind or length.")),
      list.length > state.shown
        ? h(
            "button",
            {
              type: "button",
              className: "byt-home-more",
              onclick: () => {
                state.shown += PAGE;
                render();
              },
            },
            `Show more (${list.length - state.shown} left)`
          )
        : null
    );
  }

  // ---------- Page frame ----------
  function greeting() {
    const hour = new Date().getHours();
    return hour < 5 ? "Good night" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  }

  // "You've grown most in X lately" only when it's true (Tester, 2026-12-23):
  // X is the goal of the most good videos (6+) you watched at least half of
  // in the last two weeks, and it takes two. goals[0] counts good videos in
  // the library, watched or not, so a fresh account got "Maths" from nothing.
  const GROWN_DAYS = 14;
  function grownMost() {
    const since = Date.now() - GROWN_DAYS * 86400000;
    const count = new Map();
    for (const it of items) {
      const w = it.watch;
      if (!w || score(it) < 6 || isMusic(it) || hiddenByYou(it)) continue;
      if (!(isWatched(it) || watchedShare(it) >= 0.5)) continue;
      if ((w.lastOpened || w.firstOpened || 0) < since) continue;
      const goal = goalsOf(it)[0];
      if (goal) count.set(goal, (count.get(goal) || 0) + 1);
    }
    let best = "", most = 1;
    for (const [goal, n] of count) if (n > most) [best, most] = [goal, n];
    return best;
  }

  function topBar() {
    const music = musicOnly() ? items.filter((it) => isMusic(it) && !hiddenByYou(it)).length : 0;
    const grown = !musicOnly() && !everyoneOn() ? grownMost() : "";
    const hello = BYT_ACCOUNT.isGuest() && !everyoneOn()
      ? "You're signed out of YouTube. Sign in to see your own library."
      : musicOnly()
      ? everyoneOn()
        ? "Music stays on your own page."
        : music
          ? `Your music: ${music} song${music === 1 ? "" : "s"} and mixes you've come across.`
          : "Your music shows up here as you come across it."
      : !everyoneOn()
      ? grown
        ? `You've grown most in ${cap(grown)} lately. Here's where to go next.`
        : "What do you want to grow in today?"
      : notJoined()
        ? "The good videos other Sprouts found."
        : everyone.error && !everyone.items.length
        ? "Couldn't reach everyone's videos right now. Your own are one click away."
        : everyone.people > 1
          ? `${items.length} videos shared by ${everyone.people} Sprouts. Best scores first.`
          : !onlyYou()
            ? `${items.length} video${items.length === 1 ? "" : "s"} from 1 other Sprout. Yours join in once ${sharing() ? "your AI has checked them" : "you share"}.`
          : items.length > 1
            ? `${items.length} videos here so far, all shared by you.`
            : "Right now it's only you. Your scores are the first ones here.";
    return h(
      "div",
      { className: "byt-home-top" },
      state.view === "library"
        ? h("div", { className: "byt-home-hello" }, h("h1", null, musicOnly() ? (everyoneOn() ? "Everyone's music" : "Your music") : everyoneOn() ? "Everyone's library" : "Your library"))
        : h("div", { className: "byt-home-hello" }, h("h1", null, greeting()), h("p", null, hello)),
      // Mine / Everyone / Library live in the floating top bar now
      // (islandNav); the library still lets you pick whose library.
      h("div", { className: "byt-home-switches" }, state.view === "library" && shareOk ? sourceSwitch() : null, sinceSwitch())
    );
  }

  // Mine | Everyone, with the same sliding thumb as the other switches.
  const PERSON = ["M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"];
  const PEOPLE = ["M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z", "M17 11.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6z", "M2.5 20c1-3.5 3.6-5.5 6.5-5.5s5.5 2 6.5 5.5", "M15 14.6c2.8-.3 5 1.4 6.5 4.9"];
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
  function sourceSwitch() {
    const pick = async (source) => {
      if (state.source === source) return;
      Object.assign(state, { source, goal: "", sub: "", shown: PAGE });
      saveState();
      if (source === "everyone") await loadShared(false);
      useSource();
      renderTop();
    };
    const btn = (source, label, paths) =>
      h(
        "button",
        {
          type: "button",
          className: `byt-home-tab${state.source === source ? " on" : ""}`,
          "aria-pressed": String(state.source === source),
          onclick: () => pick(source),
        },
        icon(paths),
        label
      );
    requestAnimationFrame(() => {
      const nav = document.querySelector(`#${ROOT_ID} .byt-home-source`);
      if (nav) BYT_UI.springThumb(nav, "home-source");
    });
    return h("nav", { className: "byt-home-source", "aria-label": "Whose videos" }, btn("mine", "Mine", PERSON), btn("everyone", "Everyone", PEOPLE));
  }

  // The floating top bar (Tom picked "Floating island", 2026-12-23):
  // on your page YouTube's bar becomes a glass capsule (home.css), and
  // where you are on your page sits in it, next to the Sprout button.
  const ISLAND_ID = "byt-island-nav";
  const BOOKS = ["M5 4h4v16H5z", "M10 4h4v16h-4z", "M15.5 4.6l3.8-1 3.7 14.5-3.8 1z"];
  const TILES = ["M4 4h7v7H4z", "M13 4h7v7h-7z", "M4 13h7v7H4z", "M13 13h7v7h-7z"];
  const HOUSE = ["M3.5 11 12 4l8.5 7", "M5.5 9.5V20h13V9.5", "M10 20v-5.5h4V20"];
  async function go(source, view) {
    if (location.pathname !== "/") {
      // From a video or any other page: to your page, through YouTube's own
      // way home (its logo link, hidden but still there) so the page doesn't
      // load again.
      Object.assign(state, { source, view, shown: PAGE }, state.source !== source ? { goal: "", sub: "" } : {});
      saveState();
      const logo = document.querySelector("ytd-masthead ytd-topbar-logo-renderer a#logo, ytd-masthead a#logo");
      const from = location.href;
      topSoon = true;
      if (!logo) return location.assign("/");
      logo.click();
      // YouTube didn't take it: load the page. Not once it has started to go:
      // coming straight back would send you home again.
      const late = setTimeout(() => {
        if (location.href === from) location.assign("/");
      }, 3000);
      const gone = () => clearTimeout(late);
      window.addEventListener("pagehide", gone, { once: true });
      for (const type of ["yt-navigate-start", "yt-navigate-finish"]) document.addEventListener(type, gone, { once: true });
      return;
    }
    if (state.source === source && state.view === view) return toTop();
    const newSource = state.source !== source;
    Object.assign(state, { source, view }, newSource ? { goal: "", sub: "", shown: PAGE } : {});
    saveState();
    if (newSource && source === "everyone") await loadShared(false);
    if (newSource) useSource();
    renderTop();
  }
  function islandNav() {
    const start = document.querySelector("ytd-masthead #start");
    let nav = document.getElementById(ISLAND_ID);
    const away = onWatch() || onResults();
    if (!start || !(document.getElementById(ROOT_ID) || away)) {
      if (nav) nav.remove();
      return;
    }
    // On a video or in search none of them is where you are.
    const where = away ? "" : state.view === "library" ? "library" : state.source === "everyone" && shareOk ? "everyone" : "mine";
    const btn = (key, label, paths, onclick) => {
      const b = h("button", { type: "button", className: `byt-home-tab${where === key ? " on" : ""}`, "aria-pressed": String(where === key), title: label, onclick }, icon(paths), h("span", null, label));
      return b;
    };
    // On a video (and in search) the first tab is the way home: back to your Sprout page
    // as you left it, with its word at every width (Tom, 2026-12-24: the
    // Sprout button is now only the switch between the two looks).
    const home = () => go(state.source === "everyone" && shareOk ? "everyone" : "mine", "home");
    const homeTab = () => {
      const b = btn("home", "Home", HOUSE, home);
      b.classList.add("byt-home-tab-home");
      b.title = "Back to your Sprout page";
      return b;
    };
    const items = away
      ? [
          homeTab(),
          ...(shareOk ? [btn("everyone", "Everyone", PEOPLE, () => go("everyone", "home"))] : []),
          btn("library", "Library", BOOKS, () => go(shareOk ? state.source : "mine", "library")),
        ]
      : shareOk
      ? [
          btn("mine", "Mine", PERSON, () => go("mine", "home")),
          btn("everyone", "Everyone", PEOPLE, () => go("everyone", "home")),
          btn("library", "Library", BOOKS, () => go(state.source, "library")),
        ]
      : [btn("mine", "Shelves", TILES, () => go("mine", "home")), btn("library", "Library", BOOKS, () => go("mine", "library"))];
    if (!nav) {
      nav = h("nav", { id: ISLAND_ID, "aria-label": "Your Sprout page" });
      const mark = document.getElementById(BUTTON_ID);
      if (mark) mark.after(nav);
      else start.append(nav);
    }
    nav.replaceChildren(...items);
    requestAnimationFrame(() => BYT_UI.springThumb(nav, "island"));
  }

  // The words come and go with the window's width (home.css): fit the
  // highlight to its button again.
  window.matchMedia("(max-width: 1360px)").addEventListener("change", () => {
    const nav = document.getElementById(ISLAND_ID);
    if (nav) BYT_UI.springThumb(nav, "island");
  });

  // Away from the top of the page the island is tucked in a little; it
  // grows back only at the top (home.css).
  window.addEventListener(
    "scroll",
    () => document.documentElement.classList.toggle("byt-island-small", window.scrollY > 40),
    { passive: true }
  );

  // YouTube's fixed top bar would cover our title and tabs: start below
  // it. (The frosted strip for the feed's chips is shrunk in home.css.)
  function clearTopBar(el) {
    const bars = [...document.querySelectorAll("ytd-masthead, #masthead-container, ytd-masthead #container")]
      .map((b) => b.getBoundingClientRect())
      .filter((r) => r.height > 0 && r.top <= 1);
    if (!bars.length) return;
    // The island is still growing out of YouTube's bar when we first draw, so
    // take where it ends up (10 + 60 px, home.css), or the title moves later.
    const coverBottom = Math.max(70, ...bars.map((r) => r.bottom));
    const top = el.getBoundingClientRect().top + window.scrollY; // where we start on the page
    el.style.paddingTop = `${Math.max(24, Math.round(coverBottom - top + 26))}px`;
  }

  function onHome() {
    return location.pathname === "/" && settings.myHome;
  }

  // Buttons that change what the page shows take you to its top (Tom,
  // 2026-12-24). Buttons on one video, "more" buttons and the search box
  // leave you where you are. Again in the next frame: ai-content.js holds the
  // cards on screen still when the music switch moves.
  function toTop() {
    window.scrollTo(0, 0);
    requestAnimationFrame(() => window.scrollTo(0, 0));
  }
  function renderTop() {
    render();
    toTop();
  }
  let topSoon = false; // on the way from a video to your page

  // Both of Sprout's pages are dark. With YouTube's light theme its own text
  // and icons there would stay black on dark green, so YouTube's dark theme
  // is on for as long as you're on one of them.
  // The mark on <html> tells the next version that the dark theme is ours
  // (leftovers.js), or it would stay on until the page is loaded again.
  let madeDark = false; // Sprout switched the dark theme on in this page
  function darkText() {
    const root = document.documentElement;
    const ours = root.matches(".byt-myhome, .byt-watch, .byt-results");
    if (ours && !root.hasAttribute("dark")) {
      root.setAttribute("dark", "");
      root.setAttribute("data-byt-dark", "");
      root.removeAttribute("data-byt-light");
      madeDark = true;
    } else if (!ours && root.hasAttribute("data-byt-dark")) {
      root.removeAttribute("dark");
      root.removeAttribute("data-byt-dark");
    }
    if (madeDark && !ours && !root.hasAttribute("dark")) lightAgain();
  }
  // A page that loads with Sprout on finds the dark theme there, and YouTube
  // copies it onto its top bar and the video page, with its dark glow behind
  // the player (home.css hides that). Switched off, those copies have to go
  // too, or the page stays half dark (seen on real YouTube, 2026-12-24).
  // In theatre mode YouTube's bar is dark in the light theme as well.
  let staysLight = null;
  function lightAgain() {
    document.documentElement.setAttribute("data-byt-light", "");
    // The next video you open gets the copies again, a moment later. And out
    // of theatre mode the bar may stay dark, because YouTube thinks it is.
    if (!staysLight) {
      let since = 0;
      let times = 0;
      let later = 0;
      staysLight = new MutationObserver(() => {
        // Never a tug-of-war, should YouTube put them back each time.
        if (Date.now() - since > 1000) [since, times] = [Date.now(), 0];
        if (++times <= 20) darkText();
        else later ||= setTimeout(() => ((later = 0), darkText()), 1000);
      });
      staysLight.observe(document.documentElement, { subtree: true, attributeFilter: ["is-dark-theme", "page-dark-theme", "theater", "fullscreen", "full-bleed-player"] });
    }
    for (const el of document.querySelectorAll("[is-dark-theme], [page-dark-theme]")) {
      takeOff(el, "is-dark-theme");
      takeOff(el, "page-dark-theme");
    }
    if (document.querySelector("ytd-watch-flexy:is([theater], [fullscreen], [full-bleed-player])") && location.pathname === "/watch") return;
    const bar = document.querySelector("ytd-masthead");
    if (!bar) return;
    takeOff(bar, "dark");
    // In case its search box and bell didn't hear of it.
    setTimeout(() => {
      if (document.documentElement.hasAttribute("dark") || bar.hasAttribute("dark")) return;
      for (const el of bar.querySelectorAll('[class*="ytSearchbox"][class*="Dark"], .ytSpecIconBadgeShapeStyleOverlay')) {
        el.classList.remove(...[...el.classList].filter((c) => /^ytSearchbox\w*Dark$|^ytSpecIconBadgeShapeStyleOverlay$/.test(c)));
      }
    }, 600);
  }
  // YouTube puts its own setAttribute and removeAttribute in place of the
  // browser's, and they tell its components what changed. An add-on's calls go
  // past them: the mark goes, but the component still thinks it's dark (its
  // search box stayed black, the bell white). So the change is made from the
  // page's side.
  function takeOff(el, name) {
    if (!el.hasAttribute(name)) return;
    try {
      (el.wrappedJSObject || el).removeAttribute(name);
    } catch (e) {
      // YouTube's own code failed on it: take it off anyway
    }
    el.removeAttribute(name);
  }

  function render() {
    resultsPage();
    watchPage();
    const browse = document.querySelector('ytd-browse[page-subtype="home"]');
    let root = document.getElementById(ROOT_ID);
    const active = onHome() && browse;
    document.documentElement.classList.toggle("byt-myhome", !!active);
    darkText();
    if (!active) {
      if (root) root.remove();
      ensureButton();
      // Not going to show the Sprout page after all: lift the cover.
      if (settingsReady && !onHome()) bootDone();
      return;
    }
    // YouTube's feed keeps loading below, filtered, so new videos keep
    // arriving; the engine scores cards in [data-byt-harvest] first.
    const grid = browse.querySelector("ytd-rich-grid-renderer");
    if (grid) grid.setAttribute("data-byt-harvest", "");
    const scrollY = window.scrollY;
    const fresh = h(
      "div",
      { id: ROOT_ID },
      topBar(),
      goalStrip(),
      state.view === "library" ? libraryView() : homeView(),
      h(
        "div",
        { className: "byt-home-fresh" },
        h("h2", null, "Fresh from YouTube"),
        h("span", { className: "byt-home-note" }, state.since !== "any" && sinceOk() ? byShown() ? "Filtered as usual. All of it is being shown to you now." : `Filtered as usual, and only videos${timeWords()}.` : "Filtered as usual. Everything here is sorted into your shelves.")
      )
    );
    if (root) root.replaceWith(fresh);
    else browse.prepend(fresh);
    clearTopBar(fresh);
    window.scrollTo(0, scrollY);
    timeFeedSoon();
    ensureButton();
  }

  async function show(force, wait = 0) {
    if (!onHome()) {
      topSoon = false;
      return render();
    }
    await Promise.all([load(force), wait && new Promise((r) => setTimeout(r, wait))]);
    // Switched off again while it waited: YouTube's page stays.
    if (!onHome()) return render();
    render();
    if (topSoon) toTop();
    topSoon = false;
    if (document.getElementById(ROOT_ID)) requestAnimationFrame(bootDone);
  }

  // The Sprout button next to the YouTube logo is one switch between
  // Sprout's look and YouTube's own, on every page (Tom, 2026-12-24). It's
  // the myHome setting, so it stays as you left it: on the next page, after
  // a reload and in your other tabs.
  const BUTTON_ID = "byt-mypage";
  // How long the knob travels: --byt-travel in home.css.
  const TRAVEL_MS = 700;
  async function toggleSprout() {
    if (!settingsReady) return;
    const on = !settings.myHome;
    settings = { ...settings, myHome: on };
    rememberHome(on);
    browser.storage.sync.set({ myHome: on }).catch(() => {});
    // The knob answers the click at once (Tom: the switch felt jumpy; on
    // the home page it waited 0.15-0.4 s for the library and the page).
    ensureButton();
    // The Sprout page comes in as the knob lands, not under it: building
    // it mid-travel stopped the knob. Its library is read meanwhile.
    if (onHome()) await show(true, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : TRAVEL_MS);
    else render();
    toTop();
    // Channels and the rest look the same either way.
    if (!["/", "/watch", "/results"].includes(location.pathname)) {
      BYT_UI.toast(on ? "Sprout is on. You'll see it on the home page, on videos and in search." : "YouTube's own look is on, on the home page, on videos and in search too.");
    }
  }
  // The Better YouTube mark: a stem with two leaves.
  function sprout() {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    for (const [d, filled] of [
      ["M12 21v-8.5", false],
      ["M12 12.5C12 8 15 5 20.5 4.5 20.5 9.5 17 12.5 12 12.5z", true],
      ["M12 15c0-3.6-2.6-6-7.5-6.2C4.5 12.6 7.2 15 12 15z", true],
    ]) {
      const path = document.createElementNS(NS, "path");
      path.setAttribute("d", d);
      path.setAttribute("fill", filled ? "currentColor" : "none");
      path.setAttribute("stroke", filled ? "none" : "currentColor");
      svg.append(path);
    }
    return svg;
  }
  // YouTube's logo narrows away in step with the knob only if it starts from
  // its real width, not from a guess (home.css). Measured at the click, when
  // the logo has surely loaded, and let go again once it's back: kept, it
  // could cut the logo off after the window changed.
  // Smoothness (2026-12-25): the width is kept on the logo itself, not on
  // the page (a value on <html> made the browser restyle the whole page twice
  // per click), and it's not measured while the logo is still moving, rather
  // than stopping it to measure (two more full restyles).
  let logoTimer = null;
  function measureLogo() {
    const html = document.documentElement;
    const logo = document.querySelector("ytd-masthead #start ytd-topbar-logo-renderer");
    if (!logo) return;
    clearTimeout(logoTimer);
    if (html.matches(".byt-sprout-on, .byt-myhome, .byt-watch, .byt-results")) {
      logoTimer = setTimeout(() => {
        if (!html.matches(".byt-sprout-on")) logo.style.removeProperty("--byt-logo-w");
      }, 1500);
      return;
    }
    // Clicked again while the logo was still growing back: the width from
    // before is right.
    if (logo.style.getPropertyValue("--byt-logo-w")) return;
    if (logo.getAnimations?.().length) return;
    const w = logo.getBoundingClientRect().width;
    if (!w || w > 400) return;
    // Taken in at once, without gliding there, so its narrowing starts from
    // this width (only the logo's own style is worked out again: cheap).
    logo.style.transition = "none";
    logo.style.setProperty("--byt-logo-w", `${Math.ceil(w)}px`);
    void getComputedStyle(logo).maxWidth;
    logo.style.transition = "";
  }
  // The switch has another place in each look, so after a press YouTube's logo
  // or the Home button can lie where it was, and a second press there left
  // the page (seen on real YouTube, 2026-12-24). As long as the pointer hasn't
  // moved, another click is still meant for the switch.
  let pressedAt = null;
  const awayFrom = (e) => Math.hypot(e.clientX - pressedAt.x, e.clientY - pressedAt.y) > 6;
  function pressSwitch(e) {
    // The click at the end of the knob's travel plays only after a click,
    // not when a page opens (home.css).
    document.getElementById(BUTTON_ID)?.classList.add("byt-moved");
    pressedAt = e.detail ? { x: e.clientX, y: e.clientY, t: Date.now() } : null; // not from the keyboard
    measureLogo();
    toggleSprout();
  }
  window.addEventListener("pointermove", (e) => pressedAt && awayFrom(e) && (pressedAt = null), { capture: true, passive: true });
  window.addEventListener(
    "click",
    (e) => {
      if (!pressedAt || !e.detail || e.button || e.target.closest?.(`#${BUTTON_ID}`)) return;
      if (awayFrom(e) || Date.now() - pressedAt.t > 5000) {
        pressedAt = null;
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      pressSwitch(e);
    },
    true
  );
  function ensureButton() {
    const start = document.querySelector("ytd-masthead #start");
    if (!start) return;
    let b = document.getElementById(BUTTON_ID);
    if (!b) {
      b = h(
        "button",
        {
          type: "button",
          id: BUTTON_ID,
          onclick: (e) => {
            e.preventDefault();
            pressSwitch(e);
          },
          // Ollama needs a moment to let go of the graphics chip, so the AI
          // makes way when you reach for the switch, not only at the press
          // (on Tom's Mac the glide stuttered with Scout or Sage at work).
          onpointerenter: () => BYT_ACCOUNT.send({ type: "makeWay" }).catch(() => {}),
        },
        // A switch whose knob is the Sprout mark (Tom, 2026-12-24): off,
        // the knob sits left on a grey track; on, right on a green one. In
        // the island it opens out to carry the name, where YouTube's logo
        // was (home.css).
        h("span", { className: "byt-mypage-word", "aria-hidden": "true" }, "Sprout"),
        h("span", { className: "byt-mypage-knob" }, sprout())
      );
      start.append(b);
    }
    const on = settingsReady ? settings.myHome : lastHome();
    // On, Sprout's name takes the place of YouTube's logo on every page
    // (Tom, 2026-12-24); off, YouTube's logo is back (home.css).
    document.documentElement.classList.toggle("byt-sprout-on", !!on);
    b.classList.toggle("on", on);
    b.setAttribute("role", "switch");
    b.setAttribute("aria-checked", on ? "true" : "false");
    b.removeAttribute("aria-pressed");
    b.setAttribute("aria-label", "Sprout's look");
    b.title = on ? "Sprout is on. Click for YouTube's own look." : "YouTube's own look. Click for Sprout.";
    homeLink(on);
    islandNav();
  }
  // YouTube's logo was the way home. Where Sprout's name stands in for it
  // and there's no island (channels and the rest), a Home button sits
  // beside the switch. The Sprout page, videos and search have the island's.
  const HOME_LINK = "byt-home-link";
  function homeLink(on) {
    const b = document.getElementById(BUTTON_ID);
    let link = document.getElementById(HOME_LINK);
    const want = on && b && location.pathname !== "/" && !onWatch() && !onResults();
    if (!want) {
      if (link) link.remove();
      return;
    }
    if (!link) {
      link = h(
        "button",
        { type: "button", id: HOME_LINK, title: "Your Sprout page", onclick: () => go(state.source === "everyone" && shareOk ? "everyone" : "mine", "home") },
        icon(HOUSE),
        h("span", null, "Home")
      );
    }
    if (link.previousElementSibling !== b) b.after(link);
  }

  // ---------- Search results (2026-12-25) ----------
  // YouTube's results, ads and filters, in Sprout's look: the island, the
  // glow, the green (home.css, html.byt-results). Searching felt like
  // leaving Sprout (the look over the whole site, 2026-12-25); the
  // coordinator picked this look over YouTube's own.
  const onResults = () => location.pathname === "/results" && settings.myHome;
  function resultsPage() {
    const on = onResults();
    trailBar();
    if (on === document.documentElement.classList.contains("byt-results")) return;
    document.documentElement.classList.toggle("byt-results", on);
    darkText();
    // YouTube lays out its results for the side strip it thinks is there.
    rowChanged();
    if (on) askShare();
  }

  // ---------- Video page (Tom, 2026-12-23) ----------
  // YouTube's own video page with everything people expect on it (player,
  // title, likes, description, comments, Up next), in Sprout's look: the
  // floating island, the Aurora glow and glass (home.css, html.byt-watch).
  // Sprout adds its badge next to the likes and two chips above Up next:
  // the same kind of video, and "Go deeper". The player is untouched.
  const onWatch = () => location.pathname === "/watch" && settings.myHome;
  const watchId = () => new URLSearchParams(location.search).get("v") || "";
  const WATCH_BADGE = "byt-watch-badge";
  const NEXT_CHIPS = "byt-next-chips";
  const NEXT_LIB = "byt-next-library";
  const next = { mode: "", id: "", timer: 0, limit: 0 }; // mode: "" (YouTube's), "kind" or "deeper"
  let watchBusy = false;
  // This video's own record, read by itself: the whole library is only
  // needed for "Go deeper", and reading it every half minute while a
  // video plays would keep the computer busy. Not known yet (opened from a
  // link, or not scored): it gets what its card would show (asked), Scout
  // scores it, and it's looked up again now and then.
  const now = { id: "", at: 0, item: null, asked: false };
  const WATCH_AGAIN = 5000;
  async function readWatch() {
    const id = watchId();
    const settled = now.item && now.item.verdict && !now.item.verdict.quick;
    if (now.id === id && (settled || Date.now() - now.at < WATCH_AGAIN)) return;
    if (now.id !== id) Object.assign(now, { item: null, asked: false });
    Object.assign(now, { id, at: Date.now() });
    const keys = [BYT_LIBRARY.libKey(id), BYT_FILTER.scoreKey(id)];
    const got = await BYT_ACCOUNT.read(keys);
    if (now.id !== id) return;
    const rec = got[keys[0]];
    const saved = BYT_FILTER.capScore(got[keys[1]] || null);
    now.item = rec ? { ...rec, verdict: saved || (now.item && now.item.verdict) || null } : null;
    if (!rec || saved || now.asked || !settings.aiFilter) return;
    now.asked = true;
    const ask = async (score) => {
      const { verdict } = (await BYT_ACCOUNT.send({ type: "watchVerdict", id, score })) || {};
      // Something settled meanwhile (your own mark) stays.
      if (now.id !== id || !now.item || !verdict || (now.item.verdict && !now.item.verdict.quick)) return;
      now.item = { ...now.item, verdict };
    };
    await ask(false);
    if (now.id !== id || (now.item && now.item.verdict && !now.item.verdict.quick)) return;
    // Scout may be busy for a while: the page doesn't wait for it. With
    // Ollama closed the background scores it later.
    ask(true).then(() => onWatch() && watchId() === id && watchPage(), () => now.id === id && (now.asked = false));
  }
  // The island shows "Everyone" only when there is a shared list.
  let shareAsked = false;
  async function askShare() {
    if (shareAsked || loadedAt) return;
    shareAsked = true;
    const status = await BYT_ACCOUNT.send({ type: "shareStatus" }).catch(() => null);
    if (!(status && status.available)) return;
    shareOk = true;
    everyone.status = status;
    islandNav();
  }
  const watchItem = () => (now.id === watchId() ? now.item : null);
  const watchKind = () => {
    const it = watchItem();
    const k = it && it.verdict && BYT_UI.kindOf(it.verdict);
    return k && k !== "junk" && k !== "music" ? k : "";
  };

  async function watchPage() {
    const on = onWatch();
    if (on !== document.documentElement.classList.contains("byt-watch")) {
      document.documentElement.classList.toggle("byt-watch", on);
      rowChanged();
    }
    darkText();
    if (!on) {
      document.documentElement.classList.remove("byt-watch-grow");
      for (const id of [WATCH_BADGE, NEXT_CHIPS, NEXT_LIB]) document.getElementById(id)?.remove();
      likesSize.disconnect();
      rowFill.disconnect();
      sized = [];
      delete document.documentElement.dataset.bytTight;
      setNext("");
      return;
    }
    if (next.id !== watchId()) {
      next.id = watchId();
      setNext("");
    }
    ensureButton();
    if (watchBusy) return;
    watchBusy = true;
    try {
      await Promise.all([readWatch(), askShare()]);
    } catch (e) {
      return; // the background is restarting: tried again soon
    } finally {
      watchBusy = false;
    }
    if (!onWatch()) return;
    // Beside a learn, make or think video, the column quiets videos that
    // score 5 or less (hide.css), so a fun 4 doesn't stand out among learn
    // 9s (the look over the whole site, 2026-12-25). Nothing moves.
    document.documentElement.classList.toggle("byt-watch-grow", ["learn", "make", "think"].includes(watchKind()));
    watchBadge();
    nextChips();
    deeperStart();
  }

  // Sprout's badge for this video, before YouTube's like button. Only when
  // Sprout has a score for it.
  function watchBadge() {
    const row = document.querySelector("ytd-watch-metadata #actions");
    const it = watchItem();
    let b = document.getElementById(WATCH_BADGE);
    if (!row || !it || !it.verdict) {
      if (b) b.remove();
      return;
    }
    if (!(b && b.dataset.bytHomeId === it.id && b.parentElement === row && b.bytScore === JSON.stringify(it.verdict))) {
      if (b) b.remove();
      b = h("div", {
        id: WATCH_BADGE,
        dataset: { bytHomeId: it.id, bytTitle: it.title || "", bytChannel: it.channel || "", bytVerdict: "keep", bytScore: String(score(it)) },
      });
      b.bytScore = JSON.stringify(it.verdict);
      BYT_UI.renderBadge(b, it.verdict);
      row.append(b);
    }
    levelBadge();
  }
  // YouTube counts how many buttons fit in its row and moves the rest into
  // its ⋯ menu. It doesn't know about the badge, so a badge among its buttons
  // pushed its ⋯ out of sight (Tester, 2026-12-24). So the badge takes no part
  // in the row: home.css makes YouTube's row narrower from the start, and the
  // badge lies in that strip, right before the like button. It's measured from
  // the like button itself, and again whenever anything in the row changes
  // size: YouTube fills it in late, and theatre mode or a narrower window
  // moves it.
  const likesSize = new ResizeObserver(() => levelBadge());
  let sized = [];
  // Buttons that come in late without changing any size.
  const rowFill = new MutationObserver(() => levelBadge());
  // YouTube's likes, share and ⋯ take about 250. What's left decides the badge:
  // the whole one, "1" = without its word, "2" = only the score, "3" = none.
  const rowRoom = (width) => (width >= 410 ? "" : width >= 356 ? "1" : width >= 300 ? "2" : "3");
  function levelBadge() {
    const row = document.querySelector("ytd-watch-metadata #actions");
    const b = document.getElementById(WATCH_BADGE);
    if (!row || !onWatch()) return;
    const likes = row.querySelector("#top-level-buttons-computed");
    const like = likes && likes.querySelector("like-button-view-model button, segmented-like-dislike-button-view-model button, button");
    const parts = [row, likes && likes.parentElement, ...(likes ? likes.parentElement.children : []), like].filter(Boolean);
    if (parts.length !== sized.length || parts.some((el, i) => el !== sized[i])) {
      likesSize.disconnect();
      sized = parts;
      for (const el of parts) likesSize.observe(el);
      rowFill.disconnect();
      rowFill.observe(likes ? likes.parentElement : row, { childList: true, subtree: true });
    }
    const all = row.getBoundingClientRect();
    const root = document.documentElement;
    const room = rowRoom(all.width);
    if (all.width && room !== (root.dataset.bytTight || "")) {
      if (room) root.dataset.bytTight = room;
      else delete root.dataset.bytTight;
      rowChanged();
    }
    if (!b) return;
    const l = like && like.getBoundingClientRect();
    b.toggleAttribute("data-waiting", !(l && l.height));
    if (!l || !l.height) return;
    const put = (name, value) => {
      if (b.style.getPropertyValue(name) !== value) b.style.setProperty(name, value);
    };
    const px = (n) => `${Math.round(n * 100) / 100}px`; // YouTube's row can sit on half pixels
    put("--byt-like-h", px(l.height));
    put("--byt-like-x", px(l.left - all.right - 8));
    put("--byt-like-y", px(l.top - all.top));
  }
  // YouTube counts its buttons again when the window changes size.
  function rowChanged() {
    requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
  }

  // Two Sprout chips after YouTube's own (All, From the channel, Related…).
  function nextChips() {
    const cloud = document.querySelector("ytd-watch-flexy #secondary yt-related-chip-cloud-renderer");
    const related = document.querySelector("ytd-watch-flexy #secondary #related");
    // YouTube doesn't always show its chips (signed out, some videos):
    // then Sprout's stand on their own at the top of Up next.
    const holder = cloud ? cloud.querySelector("#chips") || cloud : related;
    let row = document.getElementById(NEXT_CHIPS);
    if (!holder) {
      if (row) row.remove();
      return;
    }
    const k = watchKind();
    const look = k && BYT_UI.KIND_LOOK[k];
    const deep = canDeepen();
    if (!deep && next.mode === "deeper") return void setNext(""); // marked as music meanwhile
    const want = `${k}|${deep}|${next.mode}`;
    if (row && row.parentElement === holder && row.dataset.want === want) return;
    if (row) row.remove();
    const chip = (mode, label, title) =>
      h(
        "button",
        {
          type: "button",
          className: `byt-next-chip${next.mode === mode ? " on" : ""}`,
          "aria-pressed": String(next.mode === mode),
          title,
          onclick: (e) => {
            e.stopPropagation();
            setNext(next.mode === mode ? "" : mode);
          },
        },
        ...[].concat(label)
      );
    row = h(
      "span",
      { id: NEXT_CHIPS, dataset: { want } },
      look ? chip("kind", cap(look.name), `Only ${look.name} videos in Up next`) : null,
      deep ? chip("deeper", [icon(DOWN), "Go deeper"], "Better videos on the same subject") : null
    );
    // First in YouTube's row: it's often full, and the end scrolls out of
    // sight (Tom, 2026-12-23).
    if (cloud) holder.prepend(row);
    else {
      row.classList.add("alone");
      holder.prepend(row);
    }
    // A click on one of YouTube's chips goes back to YouTube's list.
    if (cloud && !cloud.bytNextHooked) {
      cloud.bytNextHooked = true;
      cloud.addEventListener("click", (e) => {
        if (!e.target.closest(`#${NEXT_CHIPS}`) && e.target.closest("yt-chip-cloud-chip-renderer, chip-shape, button")) setNext("");
      });
    }
  }

  async function setNext(mode) {
    next.mode = mode;
    // The chip lights up at once: a big library takes a moment to read.
    const row = document.getElementById(NEXT_CHIPS);
    if (row) {
      row.dataset.want = "";
      nextChips();
    }
    if (mode === "deeper") {
      // Sage's searches are often ready, so give them a moment: what the
      // panel shows first stays on top.
      await Promise.all([load(false), Promise.race([deeperWords(), new Promise((done) => setTimeout(done, 300))])]);
      if (next.mode !== mode) return; // another chip meanwhile
    }
    const html = document.documentElement;
    html.classList.toggle("byt-next-own", !!mode);
    html.classList.toggle("byt-next-kind", mode === "kind");
    html.classList.toggle("byt-next-lib", mode === "deeper");
    clearInterval(next.timer);
    // Up next keeps growing and getting sorted: look again every second.
    if (mode === "kind") {
      next.limit = document.querySelectorAll(NEXT_CARDS).length + NEXT_STEP;
      markKind();
      next.timer = setInterval(markKind, 1000);
    } else {
      for (const c of document.querySelectorAll("[data-byt-next-off]")) c.removeAttribute("data-byt-next-off");
      holdNext(false);
    }
    nextDeeper();
  }

  // "Learn" (or Make, Think…): YouTube's Up next, only the same kind.
  // Cards Sprout hasn't sorted yet are "wait": out of sight but still with
  // a place on the page, or Scout would never come to them (ai-content.js).
  const NEXT_CARDS = "ytd-watch-flexy #secondary [data-byt-id]";
  function markKind() {
    const k = watchKind();
    const cards = document.querySelectorAll(NEXT_CARDS);
    for (const card of cards) {
      const badge = card.querySelector(":scope > .byt-badge");
      const v = badge && badge.bytVerdict;
      const off = !v || v.quick ? "wait" : BYT_UI.kindOf(v) === k ? null : "off";
      if (off === null) card.removeAttribute("data-byt-next-off");
      else if (card.getAttribute("data-byt-next-off") !== off) card.setAttribute("data-byt-next-off", off);
    }
    holdNext(cards.length >= next.limit);
  }

  // With most cards hidden YouTube would load Up next without end (as with
  // the feed, see holdFeed): after NEXT_STEP more it waits for the button.
  const NEXT_STEP = 60;
  const NEXT_MORE = "byt-next-more";
  function holdNext(stop) {
    document.documentElement.classList.toggle("byt-next-stop", stop);
    let more = document.getElementById(NEXT_MORE);
    const related = document.querySelector("ytd-watch-flexy #secondary #related");
    if (!stop || !related) {
      if (more) more.remove();
      return;
    }
    if (!more) {
      more = h(
        "button",
        {
          id: NEXT_MORE,
          type: "button",
          onclick: () => {
            next.limit = document.querySelectorAll(NEXT_CARDS).length + NEXT_STEP;
            markKind();
          },
        },
        "Look for more"
      );
    }
    if (more !== related.lastElementChild) related.append(more);
  }

  // ---------- Go deeper (Tom, 2026-12-25) ----------
  // Instead of YouTube's list: up to three good videos from your library on
  // the same subject as this one (deeper.js), then searches for more. A
  // search is an ordinary link: it only runs when you press it. Beside a fun
  // or news video only what scores higher is offered. Not for music, and not
  // for the subjects Sprout never brings up by itself (BYT_LIBRARY.tender).
  const DOWN = ["M12 4v15", "M6 13l6 6 6-6"];
  const LENS = ["M10.5 17a6.5 6.5 0 100-13 6.5 6.5 0 000 13z", "M15.5 15.5 20 20"];
  const canDeepen = () => {
    const it = watchItem();
    return !!(it && it.title && it.verdict && !isMusic(it) && !BYT_LIBRARY.tender(it));
  };
  // The searches for this video. Sage writes them once you've had it open for
  // a while; pressed before that, two of its themes do, and Sage's come below.
  const WORDS_AFTER = 20000;
  const deeper = { id: "", words: null, coming: true, plain: null, found: null, timer: 0 };
  const deeperSoon = (ms) => {
    clearTimeout(deeper.timer);
    deeper.timer = setTimeout(deeperWords, ms);
  };
  function deeperStart() {
    if (deeper.id === watchId()) return;
    Object.assign(deeper, { id: watchId(), words: null, coming: true, plain: null, found: null });
    deeperSoon(WORDS_AFTER);
  }
  async function deeperWords() {
    const id = watchId();
    if (!onWatch() || deeper.id !== id || deeper.words || !deeper.coming) return;
    const it = watchItem();
    if (!canDeepen() || document.hidden) {
      // Not scored yet, or another tab in front: a little later.
      if (document.hidden || !(it && it.verdict && !it.verdict.quick)) deeperSoon(10000);
      return;
    }
    const answer = await BYT_ACCOUNT.send({ type: "deeperWords", id, now: next.mode === "deeper" }).catch(() => ({ coming: true }));
    if (deeper.id !== id) return;
    deeper.words = answer && answer.words && answer.words.length ? answer.words : null;
    deeper.coming = !!(answer && answer.coming);
    if (next.mode !== "deeper") return; // Sage has it on its list now: asked again when you press the chip
    // Only if it's open and there's something new to show.
    if ((deeper.words || !deeper.coming) && document.getElementById(NEXT_LIB)) nextDeeper();
    if (deeper.coming) deeperSoon(4000);
  }
  // Back from another tab with the panel open: ask now, not after the wait.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && next.mode === "deeper" && deeper.coming) deeperSoon(0);
  });
  function searchesFor(it) {
    const all = deeper.id === it.id && deeper.words ? deeper.words : [];
    if (!deeper.plain && all.length) return all;
    // The one that was there first stays first: nothing moves under the pointer.
    deeper.plain = deeper.plain || BYT_DEEPER.plainSearch({ title: it.title, themes: themesOf(it) }, kind(it) === "light");
    return [...deeper.plain, ...all.filter((w) => !deeper.plain.includes(w))].slice(0, 3);
  }
  function nextDeeper() {
    const old = document.getElementById(NEXT_LIB);
    const here = watchItem();
    if (next.mode !== "deeper" || !here) {
      if (old) old.remove();
      return;
    }
    const after = document.querySelector("ytd-watch-flexy #secondary yt-related-chip-cloud-renderer") || document.getElementById(NEXT_CHIPS);
    if (!after) return;
    const light = BYT_DEEPER.isLight(here.verdict);
    const least = Math.max(6, light ? score(here) + 1 : 0);
    // Worked out once for this video: Sage's searches coming in later mustn't
    // change the list above them.
    if (!old || old.dataset.id !== here.id) {
      const fine = mine.items.filter(
        (it) => !BYT_LIBRARY.tender(it) && !hiddenByYou(it) && kind(it) !== "junk" && !isMusic(it) && score(it) >= least && !isWatched(it)
      );
      deeper.found = BYT_DEEPER.matches(here, fine, mine.items);
    }
    const found = deeper.found;
    const same = light && found.length ? found[0].same : null;
    const searches = searchesFor(here);
    const head = (text) => h("h2", { className: "byt-deeper-head" }, text);
    const box = h(
      "section",
      { id: NEXT_LIB, "aria-label": "Go deeper", dataset: { id: here.id } },
      head(!found.length ? "Nothing on this in your library yet" : !light ? "More on this in your library" : same ? `Also about ${cap(same)}, scored higher` : "On the same subject, scored higher"),
      found.map(({ it, on }) => nextItem(it, same || !on.length ? "" : `On ${on.join(", ")}`)),
      searches.length
        ? [
            found.length ? h("hr", { className: "byt-deeper-line" }) : null,
            found.length ? head("Find more on YouTube") : null,
            h("p", { className: "byt-deeper-note" }, "A normal YouTube search, with Sprout's scores on it."),
            ...searches.map((q) => searchLink(q, "byt-deeper-search", () => rememberTrail(here, searches))),
          ]
        : h("p", { className: "byt-deeper-note" }, deeper.coming ? "Sage is writing searches for this one." : "No searches for this one yet.")
    );
    if (old) old.replaceWith(box);
    else after.after(box);
  }
  function nextItem(it, why) {
    const href = `/watch?v=${encodeURIComponent(it.id)}`;
    const thumb = h(
      "a",
      {
        className: "byt-next-thumb",
        href,
        dataset: { bytHomeId: it.id, bytTitle: it.title || "", bytChannel: it.channel || "", bytVerdict: "keep", bytScore: String(score(it)) },
      },
      h("img", { src: `https://i.ytimg.com/vi/${encodeURIComponent(it.id)}/mqdefault.jpg`, alt: "", loading: "lazy" }),
      it.durationText ? h("span", { className: "byt-next-time" }, it.durationText) : null
    );
    if (it.verdict) BYT_UI.renderBadge(thumb, it.verdict);
    return h(
      "div",
      { className: "byt-next-item" },
      thumb,
      h(
        "div",
        { className: "byt-next-text" },
        h("a", { className: "byt-next-title", href, title: it.title || "" }, it.title || "Untitled video"),
        h("div", { className: "byt-next-meta" }, [it.channel, agoText(it)].filter(Boolean).join(" · ")),
        why ? h("div", { className: "byt-next-meta byt-next-goal" }, why) : null
      )
    );
  }
  const searchLink = (q, className, onclick) =>
    h("a", { className, href: `/results?search_query=${encodeURIComponent(q)}`, onclick }, icon(LENS), h("span", null, q));

  // On the search page it opens: the way back to the video, at the second you
  // left it, and the other searches. Kept for this tab only.
  const TRAIL = "byt-deeper-trail";
  const TRAIL_ID = "byt-deeper-bar";
  function rememberTrail(it, searches) {
    const v = document.querySelector("ytd-watch-flexy video");
    const at = v && Number.isFinite(v.currentTime) && !(v.duration - v.currentTime < 20) ? Math.floor(v.currentTime) : 0;
    try {
      sessionStorage.setItem(TRAIL, JSON.stringify({ id: it.id, title: it.title || "the video", at, searches }));
    } catch (e) {
      // no room: the search opens without the bar
    }
  }
  let trailWaits = false; // YouTube is still making its search page
  function trailBar() {
    trailWaits = false;
    const old = document.getElementById(TRAIL_ID);
    const on = onResults();
    const page = on && document.querySelector("ytd-search");
    let trail = null;
    if (on) {
      try {
        trail = JSON.parse(sessionStorage.getItem(TRAIL) || "null");
      } catch (e) {
        trail = null;
      }
    }
    const q = on ? new URLSearchParams(location.search).get("search_query") || "" : "";
    if (!trail || !Array.isArray(trail.searches) || !trail.searches.includes(q)) {
      if (old) old.remove();
      return;
    }
    trailWaits = !page;
    if (!page) return;
    const want = `${trail.id}|${q}`;
    if (old && old.parentElement === page && old.dataset.want === want) return;
    if (old) old.remove();
    const others = trail.searches.filter((w) => w !== q);
    page.prepend(
      h(
        "nav",
        { id: TRAIL_ID, "aria-label": "Go deeper", dataset: { want } },
        h(
          "a",
          { className: "byt-deeper-back", href: `/watch?v=${encodeURIComponent(trail.id)}${trail.at > 5 ? `&t=${trail.at}s` : ""}`, title: trail.title },
          icon(["M15 5l-7 7 7 7"]),
          h("span", null, `Back to “${trail.title}”`)
        ),
        others.length ? h("div", { className: "byt-deeper-or" }, h("span", null, "Or try"), others.map((w) => searchLink(w, "byt-next-chip"))) : null
      )
    );
  }

  // ---------- Music switch ----------
  // All / No music / Only music, in YouTube's top bar next to the
  // microphone, so it works on YouTube's pages and on yours. The cards
  // carry data-byt-music; hide.css does the hiding.
  const MUSIC_ID = "byt-music";
  const NOTE = ["M9 18V5l11-2v13", "M6 21a3 3 0 100-6 3 3 0 000 6z", "M17 19a3 3 0 100-6 3 3 0 000 6z"];
  const MUSIC_MODES = [
    // Everything: a 2x2 grid of tiles.
    { key: "all", title: "Show everything", paths: ["M4 4h7v7H4z", "M13 4h7v7h-7z", "M4 13h7v7H4z", "M13 13h7v7h-7z"] },
    // No music: the note, struck through.
    { key: "hide", title: "Hide music", paths: [...NOTE, "M3 3l18 18"] },
    // Only music: the note.
    { key: "only", title: "Only music", paths: NOTE },
  ];
  function glyph(paths) {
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
  function syncMusic() {
    const mode = settings.musicMode || "all";
    const html = document.documentElement;
    html.classList.toggle("byt-music-hide", mode === "hide");
    html.classList.toggle("byt-music-only", mode === "only");
    const box = document.getElementById(MUSIC_ID);
    if (!box) return;
    const i = Math.max(0, MUSIC_MODES.findIndex((m) => m.key === mode));
    const from = Number(box.style.getPropertyValue("--byt-i") || i);
    box.style.setProperty("--byt-i", String(i));
    // The thumb stretches the way it travels, then springs back (hide.css).
    const thumb = box.querySelector(".byt-music-thumb");
    if (thumb && from !== i) {
      thumb.dataset.dir = i > from ? "right" : "left";
      thumb.classList.remove("moving");
      void thumb.offsetWidth; // restart the animation
      thumb.classList.add("moving");
    }
    for (const b of box.querySelectorAll("button")) {
      const on = b.dataset.mode === mode;
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", on ? "true" : "false");
      b.tabIndex = on ? 0 : -1;
    }
  }
  async function setMusic(key) {
    if (settings.musicMode === key) return;
    settings = { ...settings, musicMode: key };
    syncMusic();
    if (document.getElementById(ROOT_ID)) render();
    // Beside a video only Up next changes: you may be reading the comments.
    if (location.pathname !== "/watch") toTop();
    await browser.storage.sync.set({ musicMode: key });
  }
  function ensureMusicSwitch() {
    const center = document.querySelector("ytd-masthead #center");
    if (!center || document.getElementById(MUSIC_ID)) return;
    // Folded (home.css), it opens out around the one chosen at that moment,
    // so a click on the folded switch changes nothing. Near the edge of the
    // window it has to open further to the left; then another one slides
    // under the pointer, and a click made while it opens isn't a choice.
    let openedAt = 0;
    const openHere = () => {
      const i = Number(box.style.getPropertyValue("--byt-i")) || 0;
      const bar = center.closest("#container") || document.documentElement;
      const edge = Math.min(bar.getBoundingClientRect().right, document.documentElement.clientWidth) - 4;
      const room = Math.max(0, edge - box.getBoundingClientRect().right) / 38;
      const cramped = 2 - i > room;
      openedAt = cramped && matchMedia("(max-width: 1240px)").matches ? Date.now() : 0;
      box.style.setProperty("--byt-at", cramped ? 2 - room : i);
    };
    const box = h(
      "div",
      {
        id: MUSIC_ID,
        role: "radiogroup",
        "aria-label": "Music videos",
        onpointerenter: openHere,
        onfocusin: (e) => {
          if (!box.contains(e.relatedTarget) && !box.matches(":hover")) openHere();
        },
        // Arrow keys move between the three, like any radio group.
        onkeydown: (e) => {
          const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
          if (!step) return;
          e.preventDefault();
          const i = MUSIC_MODES.findIndex((m) => m.key === (settings.musicMode || "all"));
          const next = MUSIC_MODES[(i + step + MUSIC_MODES.length) % MUSIC_MODES.length];
          setMusic(next.key);
          box.querySelector(`button[data-mode="${next.key}"]`)?.focus();
        },
      },
      // The pill itself sits in a track of its own, so that in a narrow
      // window it can fold down to the one you chose and open out over its
      // neighbours when pointed at (home.css).
      h(
        "span",
        { className: "byt-music-track" },
        h("span", { className: "byt-music-thumb", "aria-hidden": "true" }),
        MUSIC_MODES.map((m) =>
          h(
            "button",
            {
              type: "button",
              role: "radio",
              title: m.title,
              "aria-label": m.title,
              dataset: { mode: m.key },
              onclick: (e) => {
                e.preventDefault();
                if (e.detail && Date.now() - openedAt < 600) return;
                setMusic(m.key);
              },
            },
            glyph(m.paths)
          )
        )
      )
    );
    center.append(box);
    syncMusic();
  }

  // YouTube's feed under the Sprout page follows the time switch too
  // (Tom: "the whole page showing videos from that period"). Cards say
  // "5 hours ago"; older ones get data-byt-old and home.css hides them.
  // Cards with no age (live now, Shorts shelves, ads) stay.
  // With most cards hidden the end of the feed stays in view, so YouTube
  // would load page after page by itself, and Scout would score them all.
  // After FEED_STEP more cards the loading waits for the button.
  const FEED_STEP = 72;
  const feedStop = { since: "", limit: 0, had: 0 };
  function holdFeed(on, cards) {
    const browse = document.querySelector('ytd-browse[page-subtype="home"]');
    let more = document.getElementById("byt-feed-more");
    if (!on || feedStop.since !== state.since || cards < feedStop.had) Object.assign(feedStop, { since: on ? state.since : "", limit: cards + FEED_STEP });
    feedStop.had = cards;
    const stop = on && cards >= feedStop.limit;
    document.documentElement.classList.toggle("byt-feed-stop", stop);
    if (!stop || !browse) {
      if (more) more.remove();
      return;
    }
    if (!more) {
      more = h(
        "button",
        {
          id: "byt-feed-more",
          type: "button",
          className: "byt-home-more",
          onclick: () => {
            feedStop.limit = document.querySelectorAll(FEED_CARDS).length + FEED_STEP;
            timeFeed();
          },
        },
        "Look for more in YouTube's feed"
      );
    }
    if (more.parentElement !== browse || more !== browse.lastElementChild) browse.append(more);
  }
  const FEED_CARDS = 'ytd-browse[page-subtype="home"] ytd-rich-item-renderer';
  let feedTimer = 0;
  function timeFeed() {
    feedTimer = 0;
    // Everything in the feed is being shown to you right now, so only
    // "Uploaded" filters it.
    const on = onHome() && state.since !== "any" && sinceOk() && !byShown();
    const start = on ? sinceStart() : 0;
    const parse = globalThis.BYT_LIBRARY && BYT_LIBRARY.parseAge;
    const cards = document.querySelectorAll(FEED_CARDS);
    holdFeed(on, cards.length);
    for (const card of cards) {
      let old = false;
      if (on && parse) {
        const meta = card.querySelector("#metadata-line, yt-content-metadata-view-model");
        const age = parse(meta ? meta.textContent : "");
        old = !!(age && Date.now() - age.ms < start);
      }
      if (old) card.setAttribute("data-byt-old", "");
      else if (card.hasAttribute("data-byt-old")) card.removeAttribute("data-byt-old");
    }
  }
  const timeFeedSoon = () => {
    if (!feedTimer) feedTimer = setTimeout(timeFeed, 300);
  };

  // The home container and the masthead appear late, and YouTube
  // re-renders them.
  let pending = false;
  let watchSoon = 0;
  new MutationObserver(() => {
    if (state.since !== "any" || document.querySelector("[data-byt-old]")) timeFeedSoon();
    if (onWatch() && !watchSoon && (!document.getElementById(NEXT_CHIPS) || (!document.getElementById(WATCH_BADGE) && document.querySelector("ytd-watch-metadata #actions")))) {
      watchSoon = setTimeout(() => {
        watchSoon = 0;
        watchPage();
      }, 400);
    }
    if (trailWaits && document.querySelector("ytd-search")) trailBar();
    if (pending) return;
    const needPage = onHome() && !document.getElementById(ROOT_ID);
    const needButton =
      (!document.getElementById(BUTTON_ID) && document.querySelector("ytd-masthead #start")) ||
      (!document.getElementById(MUSIC_ID) && document.querySelector("ytd-masthead #center"));
    if (!needPage && !needButton) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      ensureButton();
      ensureMusicSwitch();
      if (needPage && document.querySelector('ytd-browse[page-subtype="home"]')) show(false);
    });
  }).observe(document.documentElement, { childList: true, subtree: true });

  document.addEventListener("yt-navigate-finish", () => {
    show(true);
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && onHome()) show(false);
  });

  browser.storage.onChanged.addListener(async (all, area) => {
    const changes = area === "local" ? BYT_ACCOUNT.changes(all) : all;
    // A newer list came in, or your videos just went out, while you look.
    const list = area === "local" && "shared" in changes;
    const joined = area === "local" && changes.share && changes.share.newValue && changes.share.newValue.joined && notJoined();
    if ((list || joined) && everyoneOn() && document.getElementById(ROOT_ID)) {
      // Drawn again only when there's something new to see.
      const seen = () => JSON.stringify([everyone.error, everyone.people, everyone.items.map((it) => [it.id, it.verdict, it.by, it.sentByYou])]);
      const before = seen();
      await loadShared(false);
      useSource();
      if (joined || seen() !== before) render();
    }
    if (area !== "sync") return;
    const before = settings.myHome;
    const next = { ...settings };
    for (const [key, change] of Object.entries(changes)) next[key] = change.newValue;
    settings = BYT.withDefaults(next);
    // Not for a switch made here: it's already done (toggleSprout).
    if ("myHome" in changes && settings.myHome !== before) {
      rememberHome(settings.myHome);
      show(true);
    }
    if ("musicMode" in changes) {
      syncMusic();
      if (document.getElementById(ROOT_ID)) render();
    }
  });

  // A page brought back by the Back button heard nothing while it was away.
  window.addEventListener("pageshow", async (e) => {
    if (!e.persisted) return;
    const { myHome } = await browser.storage.sync.get({ myHome: BYT.DEFAULTS.myHome });
    if (myHome === settings.myHome) return;
    settings = { ...settings, myHome };
    rememberHome(myHome);
    show(true);
  });

  browser.storage.sync.get(BYT.DEFAULTS).then((stored) => {
    settings = BYT.withDefaults(stored);
    settingsReady = true;
    rememberHome(settings.myHome);
    syncMusic();
    ensureMusicSwitch();
    show(true);
  });
})();
