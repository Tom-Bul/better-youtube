/* global BYT, BYT_ACCOUNT, BYT_HOME, BYT_LIBRARY, BYT_UI, browser */
// The bar on top, the Sprout switch, the music switch, and what starts it
// all. First read home-base.js: it says how the four home files fit together.

(function (home) {
  // From the files before this one.
  const {
    ROOT_ID, bootDone, rememberHome, lastHome, PAGE, state, saveState, isMusic, musicOnly,
    hiddenByYou, score, goalsOf, sinceOk, sinceStart, byShown, watchedShare, isWatched, h, load,
    loadShared, useSource, everyoneOn, cap, sinceSwitch, timeWords, goalStrip, homeView, notJoined,
    onlyYou, sharing, libraryView, icon, onResults, resultsPage, onWatch, WATCH_BADGE, NEXT_CHIPS,
    watchPage, trailBar,
  } = home;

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
    for (const it of home.items) {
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
    const music = musicOnly() ? home.items.filter((it) => isMusic(it) && !hiddenByYou(it)).length : 0;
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
        : home.everyone.error && !home.everyone.items.length
        ? "Couldn't reach everyone's videos right now. Your own are one click away."
        : home.everyone.people > 1
          ? `${home.items.length} videos shared by ${home.everyone.people} Sprouts. Best scores first.`
          : !onlyYou()
            ? `${home.items.length} video${home.items.length === 1 ? "" : "s"} from 1 other Sprout. Yours join in once ${sharing() ? "your AI has checked them" : "you share"}.`
          : home.items.length > 1
            ? `${home.items.length} videos here so far, all shared by you.`
            : "Right now it's only you. Your scores are the first ones here.";
    return h(
      "div",
      { className: "byt-home-top" },
      state.view === "library"
        ? h("div", { className: "byt-home-hello" }, h("h1", null, musicOnly() ? (everyoneOn() ? "Everyone's music" : "Your music") : everyoneOn() ? "Everyone's library" : "Your library"))
        : h("div", { className: "byt-home-hello" }, h("h1", null, greeting()), h("p", null, hello)),
      // Mine / Everyone / Library live in the floating top bar now
      // (islandNav); the library still lets you pick whose library.
      h("div", { className: "byt-home-switches" }, state.view === "library" && home.shareOk ? sourceSwitch() : null, sinceSwitch())
    );
  }

  // Mine | Everyone, with the same sliding thumb as the other switches.
  const PERSON = ["M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"];
  const PEOPLE = ["M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z", "M17 11.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6z", "M2.5 20c1-3.5 3.6-5.5 6.5-5.5s5.5 2 6.5 5.5", "M15 14.6c2.8-.3 5 1.4 6.5 4.9"];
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
    const where = away ? "" : state.view === "library" ? "library" : state.source === "everyone" && home.shareOk ? "everyone" : "mine";
    const btn = (key, label, paths, onclick) => {
      const b = h("button", { type: "button", className: `byt-home-tab${where === key ? " on" : ""}`, "aria-pressed": String(where === key), title: label, onclick }, icon(paths), h("span", null, label));
      return b;
    };
    // On a video (and in search) the first tab is the way home: back to your Sprout page
    // as you left it, with its word at every width (Tom, 2026-12-24: the
    // Sprout button is now only the switch between the two looks).
    const goHome = () => go(state.source === "everyone" && home.shareOk ? "everyone" : "mine", "home");
    const homeTab = () => {
      const b = btn("home", "Home", HOUSE, goHome);
      b.classList.add("byt-home-tab-home");
      b.title = "Back to your Sprout page";
      return b;
    };
    const items = away
      ? [
          homeTab(),
          ...(home.shareOk ? [btn("everyone", "Everyone", PEOPLE, () => go("everyone", "home"))] : []),
          btn("library", "Library", BOOKS, () => go(home.shareOk ? state.source : "mine", "library")),
        ]
      : home.shareOk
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
    return location.pathname === "/" && home.settings.myHome;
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
      if (home.settingsReady && !onHome()) bootDone();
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
    if (!home.settingsReady) return;
    const on = !home.settings.myHome;
    home.settings = { ...home.settings, myHome: on };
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
    const on = home.settingsReady ? home.settings.myHome : lastHome();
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
        { type: "button", id: HOME_LINK, title: "Your Sprout page", onclick: () => go(state.source === "everyone" && home.shareOk ? "everyone" : "mine", "home") },
        icon(HOUSE),
        h("span", null, "Home")
      );
    }
    if (link.previousElementSibling !== b) b.after(link);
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
    const mode = home.settings.musicMode || "all";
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
    if (home.settings.musicMode === key) return;
    home.settings = { ...home.settings, musicMode: key };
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
          const i = MUSIC_MODES.findIndex((m) => m.key === (home.settings.musicMode || "all"));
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
    if (home.trailWaits && document.querySelector("ytd-search")) trailBar();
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
      const seen = () => JSON.stringify([home.everyone.error, home.everyone.people, home.everyone.items.map((it) => [it.id, it.verdict, it.by, it.sentByYou])]);
      const before = seen();
      await loadShared(false);
      useSource();
      if (joined || seen() !== before) render();
    }
    if (area !== "sync") return;
    const before = home.settings.myHome;
    const next = { ...home.settings };
    for (const [key, change] of Object.entries(changes)) next[key] = change.newValue;
    home.settings = BYT.withDefaults(next);
    // Not for a switch made here: it's already done (toggleSprout).
    if ("myHome" in changes && home.settings.myHome !== before) {
      rememberHome(home.settings.myHome);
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
    if (myHome === home.settings.myHome) return;
    home.settings = { ...home.settings, myHome };
    rememberHome(myHome);
    show(true);
  });

  browser.storage.sync.get(BYT.DEFAULTS).then((stored) => {
    home.settings = BYT.withDefaults(stored);
    home.settingsReady = true;
    rememberHome(home.settings.myHome);
    syncMusic();
    ensureMusicSwitch();
    show(true);
  });

  // For the other home files.
  Object.assign(home, {
    islandNav, renderTop, darkText, render, sprout, ensureButton,
  });
})(BYT_HOME);
