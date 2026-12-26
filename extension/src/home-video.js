/* global BYT_ACCOUNT, BYT_DEEPER, BYT_FILTER, BYT_HOME, BYT_LIBRARY, BYT_UI */
// Sprout's look on YouTube's search results and video page, and Go deeper.
// First read home-base.js: it says how the four home files fit together.

(function (home) {
  // From the files before this one.
  const {
    isMusic, hiddenByYou, kind, score, themesOf, agoText, isWatched, h, load, cap, icon,
  } = home;

  // ---------- Search results (2026-12-25) ----------
  // YouTube's results, ads and filters, in Sprout's look: the island, the
  // glow, the green (home.css, html.byt-results). Searching felt like
  // leaving Sprout (the look over the whole site, 2026-12-25); the
  // coordinator picked this look over YouTube's own.
  const onResults = () => location.pathname === "/results" && home.settings.myHome;
  function resultsPage() {
    const on = onResults();
    trailBar();
    if (on === document.documentElement.classList.contains("byt-results")) return;
    document.documentElement.classList.toggle("byt-results", on);
    home.darkText();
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
  const onWatch = () => location.pathname === "/watch" && home.settings.myHome;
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
    if (!rec || saved || now.asked || !home.settings.aiFilter) return;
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
    if (shareAsked || home.loadedAt) return;
    shareAsked = true;
    const status = await BYT_ACCOUNT.send({ type: "shareStatus" }).catch(() => null);
    if (!(status && status.available)) return;
    home.shareOk = true;
    home.everyone.status = status;
    home.islandNav();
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
    home.darkText();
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
    home.ensureButton();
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
  const deeper = { id: "", words: null, coming: true, side: null, sideComing: false, plain: null, found: null, timer: 0 };
  const deeperSoon = (ms) => {
    clearTimeout(deeper.timer);
    deeper.timer = setTimeout(deeperWords, ms);
  };
  function deeperStart() {
    if (deeper.id === watchId()) return;
    Object.assign(deeper, { id: watchId(), words: null, coming: true, side: null, sideComing: false, plain: null, found: null });
    deeperSoon(WORDS_AFTER);
  }
  async function deeperWords() {
    const id = watchId();
    if (!onWatch() || deeper.id !== id || !(deeper.coming || deeper.sideComing)) return;
    const it = watchItem();
    if (!canDeepen() || document.hidden) {
      // Not scored yet, or another tab in front: a little later.
      if (document.hidden || !(it && it.verdict && !it.verdict.quick)) deeperSoon(10000);
      return;
    }
    const answer = await BYT_ACCOUNT.send({ type: "deeperWords", id, now: next.mode === "deeper" }).catch(() => ({ failed: true }));
    if (deeper.id !== id) return;
    const had = JSON.stringify([deeper.words, deeper.side, deeper.coming]);
    // The background is restarting: what's there stays, asked again below.
    if (answer && !answer.failed) {
      deeper.words = answer.words && answer.words.length ? answer.words : null;
      deeper.coming = !!answer.coming;
      deeper.side = answer.side || null;
      deeper.sideComing = !!answer.sideComing;
    } else if (!answer) deeper.coming = deeper.sideComing = false;
    if (next.mode !== "deeper") return; // Sage has it on its list now: asked again when you press the chip
    // Only if it's open and there's something new to show.
    if (had !== JSON.stringify([deeper.words, deeper.side, deeper.coming]) && document.getElementById(NEXT_LIB)) nextDeeper();
    if (deeper.coming || deeper.sideComing) deeperSoon(4000);
  }
  // Back from another tab with the panel open: ask now, not after the wait.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && next.mode === "deeper" && (deeper.coming || deeper.sideComing)) deeperSoon(0);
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
      const fine = home.mine.items.filter(
        (it) => !BYT_LIBRARY.tender(it) && !hiddenByYou(it) && kind(it) !== "junk" && !isMusic(it) && score(it) >= least && !isWatched(it)
      );
      deeper.found = BYT_DEEPER.matches(here, fine, home.mine.items);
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
        : h("p", { className: "byt-deeper-note" }, deeper.coming ? "Sage is writing searches for this one." : "No searches for this one yet."),
      deeper.id === here.id && deeper.side ? sideParts(here, deeper.side, head) : null
    );
    if (old) old.replaceWith(box);
    else after.after(box);
  }
  // The other side (other.js): last, and only beside a video that argues for
  // something. What the button says is what it looks for.
  const SWAP = ["M4 9h14", "M14 5l4 4", "M20 15H6", "M10 19l-4-4"];
  function sideParts(here, side, head) {
    const q = side.searches[0];
    return [
      h("hr", { className: "byt-deeper-line" }),
      head("The other side"),
      h("p", { className: "byt-deeper-note byt-side-question" }, side.question),
      h(
        "a",
        { className: "byt-side-link", href: `/results?search_query=${encodeURIComponent(q)}`, title: `Searches YouTube for: ${q}`, onclick: () => rememberTrail(here, side.searches, side) },
        icon(SWAP),
        h("span", null, `“${side.view}”`)
      ),
      h("p", { className: "byt-deeper-note byt-side-note" }, "Opens a normal YouTube search for someone who argues this."),
    ];
  }
  function nextThumb(it) {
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
    return thumb;
  }
  function nextItem(it, why) {
    const href = `/watch?v=${encodeURIComponent(it.id)}`;
    return h(
      "div",
      { className: "byt-next-item" },
      nextThumb(it),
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
  function rememberTrail(it, searches, side) {
    const v = document.querySelector("ytd-watch-flexy video");
    const at = v && Number.isFinite(v.currentTime) && !(v.duration - v.currentTime < 20) ? Math.floor(v.currentTime) : 0;
    try {
      sessionStorage.setItem(TRAIL, JSON.stringify({ id: it.id, title: it.title || "the video", at, searches, side: side ? { view: side.view } : null }));
    } catch (e) {
      // no room: the search opens without the bar
    }
  }
  home.trailWaits = false; // YouTube is still making its search page
  function trailBar() {
    home.trailWaits = false;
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
    home.trailWaits = !page;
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
        others.length ? h("div", { className: "byt-deeper-or" }, h("span", null, "Or try"), others.map((w) => searchLink(w, "byt-next-chip"))) : null,
        trail.side ? h("div", { className: "byt-side-claim" }, icon(SWAP), h("p", null, `“${trail.side.view}”`), h("span", { className: "byt-side-says", role: "status" })) : null
      )
    );
    if (trail.side) sidePicks(trail, q, want);
  }

  // Under the bar: up to three of the results that argue the other side.
  // Sage reads the titles on this page, nothing else is opened. Their place
  // is kept from the start, so the results don't move when they come.
  const PICKS = "byt-side-picks";
  const PICKS_TICK = 700;
  const picking = { want: "", timer: 0, before: "" };
  function readResults(page, but) {
    const out = [];
    for (const card of page.querySelectorAll("ytd-video-renderer")) {
      const link = card.querySelector('a#video-title, a[href*="/watch?v="]');
      const id = link && (link.getAttribute("href") || "").match(/[?&]v=([\w-]{6,20})/);
      const name = card.querySelector("#video-title");
      const title = name ? (name.getAttribute("title") || name.textContent || "").trim() : "";
      if (!id || !title || id[1] === but || out.some((r) => r.id === id[1])) continue;
      const length = [...card.querySelectorAll('[class*="BadgeShapeText"], [class*="badge-shape__text"], ytd-thumbnail-overlay-time-status-renderer')].map((el) => (el.textContent || "").trim());
      const by = card.querySelector("ytd-channel-name #text, ytd-channel-name a");
      out.push({ id: id[1], title, channel: by ? (by.textContent || "").trim() : "", duration: length.find((t) => /^\d{1,2}(:\d{2}){1,2}$/.test(t)) || "" });
    }
    return out.slice(0, 20);
  }
  function sidePicks(trail, q, want) {
    clearTimeout(picking.timer);
    picking.want = want;
    const bar = () => (picking.want === want && onResults() && document.getElementById(TRAIL_ID)) || null;
    const says = (text) => {
      const b = bar();
      if (b) b.querySelector(".byt-side-says").textContent = text;
    };
    const place = (parts, state) => {
      const b = bar();
      if (!b) return;
      document.getElementById(PICKS)?.remove();
      if (parts) b.append(h("div", { id: PICKS, dataset: { state } }, parts));
    };
    const show = async (list, first) => {
      const keys = list.map((r) => BYT_FILTER.scoreKey(r.id));
      const got = await BYT_ACCOUNT.read(keys).catch(() => ({}));
      const items = list
        .map((r, i) => ({ id: r.id, title: r.title, channel: r.channel, durationText: r.duration, verdict: BYT_FILTER.capScore(got[keys[i]] || null) }))
        .filter((it) => !BYT_LIBRARY.tender(it) && !hiddenByYou(it) && kind(it) !== "junk" && !isMusic(it));
      says(items.length ? (items.length > 1 ? "These results argue it, going by their titles." : "This result argues it, going by its title.") : "No result here clearly argues it.");
      // Nothing found: the place that was kept stays, or the results would
      // jump up under the pointer.
      if (items.length) place(items.map((it) => nextItem(it, "")), "found");
      else place(first ? null : [], "none");
    };
    const saved = (trail.picks || {})[q];
    if (saved) return void show(saved, true);
    says("Sage is reading the results.");
    place([0, 1, 2].map(() => h("div", { className: "byt-side-empty" })), "wait");
    let last = "";
    let ticks = 0;
    const quiet = () => (says(""), place([], "wait")); // Sage can't: the search is there all the same
    const tick = async () => {
      const page = bar() && document.querySelector("ytd-search");
      if (!page) return;
      if (++ticks > 170) return quiet(); // two minutes
      const results = readResults(page, trail.id);
      const ids = results.map((r) => r.id).join();
      // Until YouTube has put this search's results there: the same list
      // twice, and not the one of the search before it.
      const settled = ids && ids === last && (ids !== picking.before || ticks > 6);
      last = ids;
      if (settled) {
        const answer = await BYT_ACCOUNT.send({ type: "sidePicks", id: trail.id, q, results }).catch(() => ({ coming: true }));
        if (!bar()) return;
        if (!(answer && answer.coming)) {
          picking.before = ids;
          if (!answer || !answer.picks) return quiet();
          const list = answer.picks.map((id) => results.find((r) => r.id === id)).filter(Boolean);
          try {
            // Kept with the trail: back from one of them, it's there at once.
            const now = JSON.parse(sessionStorage.getItem(TRAIL) || "null");
            if (now && now.id === trail.id && now.side) sessionStorage.setItem(TRAIL, JSON.stringify({ ...now, picks: { ...now.picks, [q]: list } }));
          } catch (e) {
            // no room: asked again next time
          }
          return void show(list, false);
        }
      } else if (ticks > 25 && !ids) return quiet(); // no results at all
      picking.timer = setTimeout(tick, PICKS_TICK);
    };
    picking.timer = setTimeout(tick, PICKS_TICK);
  }

  // For the other home files.
  Object.assign(home, {
    onResults, resultsPage, onWatch, WATCH_BADGE, NEXT_CHIPS, now, watchPage, nextChips, trailBar,
  });
})(BYT_HOME);
