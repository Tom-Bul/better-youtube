/* global BYT_ACCOUNT, BYT_HOME, BYT_LIBRARY, BYT_MUSICKIND, BYT_UI */
// The Sprout page itself: cards, shelves, goals and the library.
// First read home-base.js: it says how the four home files fit together.

(function (home) {
  // From the files before this one.
  const {
    ROOT_ID, SHELVES, MUSIC_SHELVES, FILTERS, LENGTHS, SORTS, SHELF_FILTERS, PAGE, goalColor, state,
    saveState, isMusic, musicOk, musicOnly, artistOf, artistKey, artistNames, mkOf, hiddenByYou,
    kind, score, themesOf, goalsOf, subOf, byCount, SINCE, agoText, sinceOk, sinceStart, byShown,
    inTime, onPick, onHomeView, viewTest, goalCounts, seconds, watchedShare, isWatched, h,
    everyoneOn,
  } = home;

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
        h("span", { className: "byt-home-rest" }, it.channel && rest ? ` · ${rest}` : rest),
        // Never cut off: on narrow cards it went first (the coordinator,
        // 2026-12-26). The channel gives way first, then views and age.
        isWatched(it) ? h("span", { className: "byt-home-watched" }, it.channel || rest ? " · watched" : "Watched") : null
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
    if (id && verdict && home.now.id === id && home.now.item) {
      home.now.item = { ...home.now.item, verdict };
      if (home.onWatch()) home.nextChips(); // its kind may be another one now
    }
    const it = home.items.find((x) => x.id === id) || found.items.find((x) => x.id === id);
    if (!it || !verdict) return;
    it.verdict = verdict;
    home.mkFor = null; // the kinds of music are worked out again, your pick may have changed them
    // Every copy of the video on the page shows the change at once…
    for (const other of document.querySelectorAll(`#${ROOT_ID} [data-byt-home-id="${CSS.escape(id)}"]`)) {
      BYT_UI.renderBadge(other, verdict);
    }
    // …and a moment later the shelves are rebuilt, so a video that no
    // longer fits a shelf (or is hidden) leaves it.
    clearTimeout(reshelve);
    reshelve = setTimeout(() => {
      if (document.querySelector(`#${ROOT_ID} .byt-menu`)) return; // a menu is open: wait
      home.render();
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
    // One alone in a very narrow window: two ran past the edge at 500 px.
    return Math.max(1, n);
  }
  let fitN = 0;
  let fitTimer = 0;
  window.addEventListener(
    "resize",
    () => {
      clearTimeout(fitTimer);
      fitTimer = setTimeout(() => {
        if (fitN && goalsFit() !== fitN && document.getElementById(ROOT_ID) && !document.querySelector(`#${ROOT_ID} .byt-menu`)) home.render();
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
    const list = home.items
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
              home.renderTop();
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
    if (!home.goals.length) return null;
    // How strongly a video belongs to your top goals: a broad goal and
    // every specific theme under it count with that goal's weight.
    const top = new Map();
    for (const g of home.goals.slice(0, 5)) {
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
      note: home.goals.slice(0, 3).map((g) => cap(g.theme)).join(", "),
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
    const music = home.items.filter((it) => isMusic(it) && !hiddenByYou(it) && inTime(it));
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
      home.renderTop();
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
              home.renderTop();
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
                home.renderTop();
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
    if (!home.goals.length) {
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
      home.allSubs = false;
      saveState();
      home.renderTop();
    };
    const pickSub = (theme) => {
      Object.assign(state, { sub: state.sub === theme ? "" : theme, shown: PAGE });
      saveState();
      home.renderTop();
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
    if (state.sub && subs.findIndex((x) => x.theme === state.sub) >= SUB_SHOW) home.allSubs = true;
    const subsShown = home.allSubs ? subs : subs.slice(0, SUB_SHOW);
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
                      home.allSubs = !home.allSubs;
                      home.render();
                    },
                  },
                  home.allSubs ? "Fewer" : `${subs.length - SUB_SHOW} more`
                )
              : null
          )
        : null;
    // A goal with nothing left to see (all watched) waits until there is.
    const sorted = byCount(home.goals.map((g) => ({ ...g, videos: n(usual.goals, g.theme) }))).filter((g) => g.videos || n(here.goals, g.theme) || g.theme === state.goal);
    fitGoals = sorted;
    const SHOW = (fitN = goalsFit());
    // The goal you picked is always there, even when it isn't in the first six.
    const first = sorted.filter((g, i) => i < SHOW || g.theme === state.goal);
    const shown = home.allGoals ? sorted : first;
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
                home.allGoals = !home.allGoals;
                home.render();
              },
            },
            home.allGoals ? "Fewer" : `${more} more`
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
    const key = `${state.source}|${state.goal}|${state.sub}|${state.artist}|${state.mkind}|${state.since}|${byShown()}|${home.settings.musicMode}`;
    if (drawn && drawn.key === key) {
      const kept = drawn.ids.map((id) => home.items.find((it) => it.id === id)).filter((it) => it && ok(it));
      if (kept.length >= Math.min(3, drawn.ids.length)) return kept;
    }
    // Music has no scores: five at random, a new set each visit.
    if (musicOnly()) {
      const pool = home.items.filter(ok);
      const list = [];
      while (list.length < 5 && pool.length) list.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
      drawn = { key, ids: list.map((it) => it.id) };
      return list;
    }
    let pool = home.items.filter((it) => ok(it) && checked(it));
    // Too few top videos (early days, or a small goal): best first, as before.
    if (pool.length < 7) {
      const list = home.items.filter(ok).sort((a, b) => sure(b) - sure(a) || byBest(a, b)).slice(0, 5);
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
            home.renderTop();
          },
        },
        w.key === "any" ? "Show any time" : `Show ${w.key === "today" ? "today" : w.words} instead`
      )
    );
  }
  function sinceCount() {
    return home.items.filter((it) => onHomeView(it) && (isMusic(it) || score(it) >= 6 || !!state.goal) && onPick(it)).length;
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
    if (bare && state.since !== "any" && sinceOk() && home.items.some((it) => !hiddenByYou(it) && musicOk(it) && kind(it) !== "junk" && onPick(it))) return sinceNote(0);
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
          "Every video YouTube shows you gets sorted and saved on this computer. Scroll the feed below or search for something, and the best ones will appear here."
        )
      );
    }
    // Sharing stopped by itself: say so, or it looks as if nothing new comes.
    const st = home.everyone.status;
    const stopped = everyoneOn() && st && st.joined && !st.on && st.error === "permission taken back";
    // Early days: only you have shared so far.
    const early = stopped
      ? h(
          "div",
          { className: "byt-home-early" },
          h("span", { className: "byt-home-early-ic" }, BYT_UI.growSprout ? BYT_UI.growSprout() : home.sprout()),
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
            h("span", { className: "byt-home-early-ic" }, BYT_UI.growSprout ? BYT_UI.growSprout() : home.sprout()),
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
      h("h2", null, notJoined() ? "Join to see everyone's videos" : home.everyone.error ? "Everyone's videos didn't load" : sharing() ? "Videos are on their way" : "Nothing shared yet"),
      h("p", null, home.everyone.error ? sayError(home.everyone.error) : sharing() ? sayComing(home.everyone.status) : "Videos appear here once Sprouts start sharing. You can share yours in Sprout's panel.")
    );
  }
  const notJoined = () => home.everyone.error === "not joined";
  const onlyYou = () => home.everyone.people <= 1 && home.everyone.items.every((it) => it.sentByYou);
  const sharing = () => !!(home.everyone.status && home.everyone.status.on && home.everyone.status.joined);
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
      (!q || BYT_LIBRARY.fits(it, q));
  }
  // The page has 5,000 videos at most (load in home-base.js). A search looks
  // through the rest too: the background answers in a moment, and what it
  // found is added then.
  let found = { words: "", items: [], page: null };
  let asking = "";
  function beyondPage() {
    const words = state.search.trim().toLowerCase();
    const page = home.mine.items;
    if (words.length < 2 || everyoneOn() || home.mine.total <= page.length) return [];
    if ((found.words !== words || found.page !== page) && asking !== words) {
      asking = words;
      BYT_ACCOUNT.send({ type: "library", search: words, limit: 2000, fair: true })
        .then((answer) => {
          if (asking !== words) return; // you typed on
          const here = new Set(page.map((it) => it.id));
          found = { words, items: ((answer && answer.items) || []).filter((it) => !here.has(it.id)), page };
          if (found.items.length && state.view === "library") renderTyping();
        })
        .catch(() => {})
        .finally(() => asking === words && (asking = ""));
    }
    // While you type on, what was found for the first letters is a start.
    return found.page === page && words.includes(found.words) ? found.items : [];
  }
  // Drawn again under your hands: the cursor stays where it is in the search box.
  function renderTyping() {
    const box = document.querySelector(".byt-home-search");
    const at = box && document.activeElement === box ? [box.selectionStart, box.selectionEnd] : null;
    home.render();
    const again = document.querySelector(".byt-home-search");
    if (at && again) {
      again.focus();
      again.setSelectionRange(...at);
    }
  }
  function filtered() {
    const test = libraryTest();
    const list = [...home.items, ...beyondPage()].filter((it) => test(it) && onPick(it));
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
    const extra = SHELF_FILTERS.find((f) => f.key === state.filter && (f.key === "goals" ? !musicOnly() && !state.goal && home.goals.length : musicOnly()));
    if (extra) chips.splice(1, 0, extra);
    const chipOn = chips.some((f) => f.key === state.filter) ? state.filter : "all";
    const update = (patch) => {
      Object.assign(state, patch, { shown: PAGE });
      saveState();
      home.renderTop();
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
          state.shown = PAGE;
          saveState();
          renderTyping();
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
          : `${list.length} of ${home.total} ${everyoneOn() ? "shared" : "saved"} videos${state.goal ? ` on ${state.sub || state.goal}` : ""}${timeWords()}`),
      list.length
        ? h("div", { className: "byt-home-grid" }, list.slice(0, state.shown).map(card))
        : everyoneOn() && !home.total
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
                home.render();
              },
            },
            `Show more (${list.length - state.shown} left)`
          )
        : null
    );
  }

  // For the other home files.
  Object.assign(home, {
    cap, sinceSwitch, timeWords, goalStrip, homeView, notJoined, onlyYou, sharing, libraryTest,
    libraryView,
  });
})(BYT_HOME);
