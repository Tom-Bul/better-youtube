/* global BYT, browser */
// Runs on every youtube.com page. Applies the user's switches as classes on
// <html>, redirects Shorts, keeps autoplay off and replaces the home feed.

(function () {
  const html = document.documentElement;
  let settings = BYT.withDefaults({});

  function applyClasses() {
    for (const { key } of BYT.FEATURES) {
      html.classList.toggle(`byt-${key}`, settings[key]);
    }
  }

  function redirectShorts() {
    if (!settings.shorts) return false;
    const target = BYT.shortsToWatch(location.href);
    if (target) {
      location.replace(target);
      return true;
    }
    return false;
  }

  function enforceAutoplayOff() {
    if (!settings.autoplay) return;
    const toggle = document.querySelector(
      '.ytp-autonav-toggle-button[aria-checked="true"]'
    );
    if (toggle) toggle.click();
  }

  const CALM_ID = "byt-calm-home";

  function renderCalmHome() {
    const existing = document.getElementById(CALM_ID);
    const onHome = location.pathname === "/";
    // "Your home page" (home.js) takes over the home page when it's on.
    if (!settings.homeFeed || !onHome || settings.myHome) {
      if (existing) existing.remove();
      return;
    }
    if (existing) return;
    const browse = document.querySelector('ytd-browse[page-subtype="home"]');
    if (!browse) return;

    const box = document.createElement("div");
    box.id = CALM_ID;
    const title = document.createElement("h1");
    title.textContent = "What do you want to learn today?";
    const form = document.createElement("form");
    const input = document.createElement("input");
    input.type = "search";
    input.placeholder = "Search with intent…";
    input.setAttribute("aria-label", "Search YouTube");
    form.append(input);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const q = input.value.trim();
      if (q) location.href = `/results?search_query=${encodeURIComponent(q)}`;
    });
    const links = document.createElement("p");
    const subs = document.createElement("a");
    subs.href = "/feed/subscriptions";
    subs.textContent = "Your subscriptions";
    const later = document.createElement("a");
    later.href = "/playlist?list=WL";
    later.textContent = "Watch later";
    links.append(subs, " · ", later);
    box.append(title, form, links);
    browse.prepend(box);
    setTimeout(() => input.focus(), 0);
  }

  // The Shorts button above search results has no title any more, only its
  // word, which CSS can't read. Picking it left an empty page.
  function markShortsChip() {
    for (const chip of document.querySelectorAll("yt-chip-cloud-chip-renderer")) {
      const is = chip.textContent.trim() === "Shorts";
      if (is !== chip.hasAttribute("data-byt-shorts-chip")) chip.toggleAttribute("data-byt-shorts-chip", is);
    }
  }

  function onPageChange() {
    if (redirectShorts()) return;
    renderCalmHome();
    enforceAutoplayOff();
    markShortsChip();
  }

  // YouTube is a single-page app: it fires this event after each navigation.
  document.addEventListener("yt-navigate-finish", onPageChange);
  // The autoplay button and the home page container appear late, so keep an
  // eye on the page, but only do cheap work on each change.
  let pending = false;
  new MutationObserver(() => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      renderCalmHome();
      enforceAutoplayOff();
      markShortsChip();
    });
  }).observe(html, { childList: true, subtree: true });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    const next = { ...settings };
    for (const [key, change] of Object.entries(changes)) {
      if (key in next) next[key] = change.newValue;
    }
    settings = BYT.withDefaults(next);
    applyClasses();
    onPageChange();
  });

  // YouTube's own scripts rewrite the class list on <html>, which would drop
  // ours, so put them back whenever that happens.
  new MutationObserver(() => {
    const missing = BYT.FEATURES.some(
      ({ key }) => settings[key] !== html.classList.contains(`byt-${key}`)
    );
    if (missing) applyClasses();
  }).observe(html, { attributes: true, attributeFilter: ["class"] });

  applyClasses();
  redirectShorts();
  browser.storage.sync.get(BYT.DEFAULTS).then((stored) => {
    settings = BYT.withDefaults(stored);
    applyClasses();
    onPageChange();
  });
})();
