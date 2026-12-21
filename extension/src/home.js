/* global BYT, BYT_UI, browser */
// "Your home page": when switched on (settings.myHome), youtube.com's home
// shows shelves of the best videos the extension has already scored, plus
// a sortable library. YouTube's own feed stays underneath, filtered as
// usual, so every visit still brings in fresh videos to score.
// Data comes from the background's "library" message (see library.js).

(function () {
  const ROOT_ID = "byt-home";
  const SHELVES = [
    { key: "deep", title: "Deep dives", note: "Lectures, documentaries, long talks", test: (it) => kind(it) === "deep" },
    { key: "learn", title: "Learning", note: "Teaches a skill or explains something", test: (it) => kind(it) === "learn" },
    { key: "liked", title: "You liked", note: "Your 👍, not watched yet", test: (it) => it.verdict && it.verdict.user === "good" },
    { key: "news", title: "News", note: "News and commentary", test: (it) => kind(it) === "news" },
    { key: "light", title: "Fun", note: "Entertainment, for when you want a break", test: (it) => kind(it) === "light" },
    { key: "gaming", title: "Gaming", note: "Games and game culture", test: (it) => kind(it) === "gaming" },
  ];
  const FILTERS = [
    { key: "all", label: "All" },
    { key: "deep", label: "🎓 Deep dives" },
    { key: "learn", label: "📚 Learning" },
    { key: "news", label: "📰 News" },
    { key: "light", label: "🍿 Fun" },
    { key: "gaming", label: "🎮 Gaming" },
    { key: "liked", label: "👍 Liked" },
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
  const PAGE = 48;

  let settings = BYT.withDefaults({});
  let items = [];
  let total = 0;
  let loadedAt = 0;
  let loading = null;
  // View state lives for the tab, so going to a video and back keeps it.
  const state = Object.assign(
    { view: "home", filter: "all", length: "any", sort: "score", hideWatched: true, search: "", shown: PAGE, feedOnly: false },
    JSON.parse(sessionStorage.getItem("byt-home") || "{}")
  );
  const saveState = () => sessionStorage.setItem("byt-home", JSON.stringify({ ...state, shown: PAGE, feedOnly: false }));

  const kind = (it) => (it.verdict && it.verdict.kind) || null;
  const score = (it) => (it.verdict && typeof it.verdict.score === "number" ? it.verdict.score : -1);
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
  function isAbandoned(it) {
    return !!(it.watch && globalThis.BYT_LIBRARY && BYT_LIBRARY.isAbandoned && BYT_LIBRARY.isAbandoned(it.watch));
  }

  // Small element helper: h("div", { className: "x" }, child, "text").
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "dataset") Object.assign(el.dataset, v);
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (v != null && v !== false) el[k] = v;
    }
    for (const c of children.flat()) if (c != null && c !== false) el.append(c);
    return el;
  }

  async function load(force) {
    if (loading) return loading;
    if (!force && Date.now() - loadedAt < 30000) return;
    loading = browser.runtime
      .sendMessage({ type: "library", limit: 5000 })
      .then((answer) => {
        items = (answer && (answer.items || answer.videos)) || [];
        total = (answer && answer.total) || items.length;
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

  // ---------- Cards ----------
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
    const meta = [it.channel, it.viewsText, it.ageText].filter(Boolean).join(" · ");
    const el = h(
      "div",
      {
        className: "byt-home-card",
        dataset: { bytHomeId: it.id, bytVerdict: "keep", bytScore: String(score(it)) },
      },
      thumb,
      h("a", { className: "byt-home-title", href, title: it.title || "" }, it.title || "Untitled video"),
      h("div", { className: "byt-home-meta" }, meta, isWatched(it) ? h("span", { className: "byt-home-watched" }, " · watched") : null)
    );
    if (it.verdict) BYT_UI.renderBadge(el, it.verdict);
    return el;
  }

  // 👍/👎 on our own cards (ai-content.js handles YouTube's cards).
  document.addEventListener(
    "click",
    async (e) => {
      const button = e.target.closest && e.target.closest(".byt-home-card .byt-badge button");
      if (!button) return;
      e.preventDefault();
      e.stopPropagation();
      const el = button.closest(".byt-home-card");
      const it = items.find((x) => x.id === el.dataset.bytHomeId);
      if (!it) return;
      const previous = it.verdict || {};
      const answer = await browser.runtime.sendMessage({
        type: "feedback",
        video: { id: it.id, title: it.title || "", channel: it.channel || "" },
        vote: button.dataset.vote,
        aiScore: previous.aiScore ?? previous.score ?? null,
      });
      if (answer && answer.verdict) {
        it.verdict = { ...previous, ...answer.verdict };
        BYT_UI.renderBadge(el, it.verdict);
      }
    },
    true
  );

  // ---------- Home view: shelves ----------
  function byBest(a, b) {
    return score(b) - score(a) || (b.lastSeen || 0) - (a.lastSeen || 0);
  }

  function shelf(def) {
    const list = items
      .filter((it) => def.test(it) && (!isWatched(it) || isAbandoned(it)))
      .sort(byBest);
    if (!list.length) return null;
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
              Object.assign(state, { view: "library", filter: def.key, shown: PAGE });
              render();
            },
          },
          `Show all ${list.length}`
        )
      ),
      h("div", { className: "byt-home-row" }, list.slice(0, 8).map(card))
    );
  }

  function homeView() {
    const shelves = SHELVES.map(shelf).filter(Boolean);
    if (!shelves.length) {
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
    return h("div", null, shelves);
  }

  // ---------- Library view ----------
  function filtered() {
    const def = SHELVES.find((s) => s.key === state.filter);
    const len = LENGTHS.find((l) => l.key === state.length) || LENGTHS[0];
    const q = state.search.trim().toLowerCase();
    const list = items.filter(
      (it) =>
        kind(it) !== "junk" &&
        (!def || def.test(it)) &&
        len.test(seconds(it)) &&
        (!state.hideWatched || !isWatched(it)) &&
        (!q || `${it.title || ""} ${it.channel || ""}`.toLowerCase().includes(q))
    );
    const sorts = {
      score: byBest,
      seen: (a, b) => (b.lastSeen || 0) - (a.lastSeen || 0),
      long: (a, b) => seconds(b) - seconds(a),
      short: (a, b) => (seconds(a) || 1e9) - (seconds(b) || 1e9),
    };
    return list.sort(sorts[state.sort] || byBest);
  }

  function select(options, value, onChange, label) {
    const el = h("select", { "aria-label": label, onchange: (e) => onChange(e.target.value) });
    el.setAttribute("aria-label", label);
    for (const o of options) el.append(h("option", { value: o.key, selected: o.key === value }, o.label));
    return el;
  }

  function libraryView() {
    const list = filtered();
    const update = (patch) => {
      Object.assign(state, patch, { shown: PAGE });
      saveState();
      render();
    };
    const search = h("input", {
      type: "search",
      className: "byt-home-search",
      placeholder: "Search your library",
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
        FILTERS.map((f) =>
          h(
            "button",
            {
              type: "button",
              className: `byt-home-chip${state.filter === f.key ? " on" : ""}`,
              onclick: () => update({ filter: f.key }),
            },
            f.label
          )
        )
      ),
      h(
        "div",
        { className: "byt-home-tools" },
        search,
        select(LENGTHS, state.length, (v) => update({ length: v }), "Length"),
        select(SORTS, state.sort, (v) => update({ sort: v }), "Sort"),
        h(
          "label",
          { className: "byt-home-check" },
          h("input", { type: "checkbox", checked: state.hideWatched, onchange: (e) => update({ hideWatched: e.target.checked }) }),
          " Hide watched"
        )
      ),
      h("p", { className: "byt-home-count" }, `${list.length} of ${total} saved videos`),
      list.length
        ? h("div", { className: "byt-home-grid" }, list.slice(0, state.shown).map(card))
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
  function topBar() {
    const tab = (view, label) =>
      h(
        "button",
        {
          type: "button",
          className: `byt-home-tab${state.view === view ? " on" : ""}`,
          onclick: () => {
            state.view = view;
            saveState();
            render();
          },
        },
        label
      );
    return h(
      "div",
      { className: "byt-home-top" },
      h("h1", null, state.view === "library" ? "Your library" : "What do you want to grow in today?"),
      h(
        "nav",
        null,
        tab("home", "Shelves"),
        tab("library", "Library"),
        h(
          "button",
          {
            type: "button",
            className: "byt-home-tab",
            title: "Show YouTube's own feed for this visit",
            onclick: () => {
              state.feedOnly = true;
              render();
            },
          },
          "YouTube's feed"
        )
      )
    );
  }

  // YouTube's fixed top bar (and the frosted strip under it, where the
  // feed's chips sit) would cover our title and tabs: start below them.
  function clearTopBar(el) {
    const bars = [...document.querySelectorAll("ytd-masthead, #masthead-container, #frosted-glass")]
      .map((b) => b.getBoundingClientRect())
      .filter((r) => r.height > 0 && r.top <= 1);
    if (!bars.length) return;
    const coverBottom = Math.max(...bars.map((r) => r.bottom));
    const top = el.getBoundingClientRect().top + window.scrollY; // where we start on the page
    el.style.paddingTop = `${Math.max(24, Math.round(coverBottom - top + 20))}px`;
  }

  function onHome() {
    return location.pathname === "/" && settings.myHome;
  }

  function render() {
    const browse = document.querySelector('ytd-browse[page-subtype="home"]');
    let root = document.getElementById(ROOT_ID);
    const active = onHome() && !state.feedOnly && browse;
    document.documentElement.classList.toggle("byt-myhome", !!active);
    if (!active) {
      if (root) root.remove();
      ensureButton();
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
      state.view === "library" ? libraryView() : homeView(),
      h(
        "div",
        { className: "byt-home-fresh" },
        h("h2", null, "Fresh from YouTube"),
        h("span", { className: "byt-home-note" }, "Filtered as usual. Everything here is sorted into your shelves.")
      )
    );
    if (root) root.replaceWith(fresh);
    else browse.prepend(fresh);
    clearTopBar(fresh);
    window.scrollTo(0, scrollY);
    ensureButton();
  }

  async function show(force) {
    if (!onHome()) return render();
    await load(force);
    render();
  }

  // A "My page" button next to the YouTube logo, on every page, so the
  // page is one click away (and switches the feature on if it's off).
  const BUTTON_ID = "byt-mypage";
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
          title: "Your Better YouTube page: the best videos you've been shown",
          onclick: async (e) => {
            e.preventDefault();
            Object.assign(state, { view: "home", feedOnly: false, shown: PAGE });
            saveState();
            if (!settings.myHome) {
              settings = { ...settings, myHome: true };
              await browser.storage.sync.set({ myHome: true });
            }
            if (location.pathname !== "/") location.assign("/");
            else {
              await show(true);
              window.scrollTo(0, 0);
            }
          },
        },
        "My page"
      );
      start.append(b);
    }
    b.classList.toggle("on", !!document.getElementById(ROOT_ID));
  }

  // The home container and the masthead appear late, and YouTube
  // re-renders them.
  let pending = false;
  new MutationObserver(() => {
    if (pending) return;
    const needPage = onHome() && !state.feedOnly && !document.getElementById(ROOT_ID);
    const needButton = !document.getElementById(BUTTON_ID) && document.querySelector("ytd-masthead #start");
    if (!needPage && !needButton) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      ensureButton();
      if (needPage && document.querySelector('ytd-browse[page-subtype="home"]')) show(false);
    });
  }).observe(document.documentElement, { childList: true, subtree: true });

  document.addEventListener("yt-navigate-finish", () => {
    state.feedOnly = false;
    show(true);
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && onHome()) show(false);
  });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    const next = { ...settings };
    for (const [key, change] of Object.entries(changes)) next[key] = change.newValue;
    settings = BYT.withDefaults(next);
    if ("myHome" in changes) show(true);
  });

  browser.storage.sync.get(BYT.DEFAULTS).then((stored) => {
    settings = BYT.withDefaults(stored);
    show(true);
  });
})();
