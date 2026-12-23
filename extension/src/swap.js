// Swap: a filtered video that would leave a blurred gap (Blur mode, or a
// quiet placeholder in Hide mode so the page doesn't jump) slowly fades
// into a good video from your own library, in the same spot and the same
// size. Nothing moves, so scrolling doesn't jump, and the page is full of
// good videos instead of grey boxes. Point at it to see what it replaced;
// the ⋯ link shows the original once.
//
// Works on YouTube's home grid and the list next to a video. Uses only
// your own library ({type:"library"}), so nothing is sent anywhere.
/* global BYT_ACCOUNT, browser, BYT, BYT_UI */
(function () {
  if (globalThis.BYT_SWAP) return;
  const POOL_EVERY_MS = 5 * 60 * 1000;
  let settings = BYT.withDefaults({});
  let pool = []; // good videos not watched yet, best first
  let poolAt = 0;
  let loading = null;
  const used = new Set(); // ids swapped in on this page

  // Cards that show the blurred or placeholder look (see hide.css).
  const FILTERED = [
    'html.byt-ai-blur [data-byt-verdict="junk"]',
    'html.byt-ai-hide [data-byt-verdict="junk"][data-byt-soft="1"]',
    'html.byt-music-hide [data-byt-music="1"][data-byt-soft="1"]',
  ].join(", ");

  async function loadPool(force) {
    if (loading) return loading;
    if (!force && pool.length && Date.now() - poolAt < POOL_EVERY_MS) return pool;
    loading = BYT_ACCOUNT
      .send({ type: "library", minScore: 7, unwatchedOnly: true, sort: "score", limit: 400 })
      .then((answer) => {
        const items = (answer && (answer.items || answer.videos)) || [];
        pool = items.filter((it) => it && it.id && it.title && it.verdict && !it.verdict.music && it.verdict.kind !== "junk" && !(it.verdict.user === "hide" || it.verdict.user === "junk"));
        poolAt = Date.now();
        return pool;
      })
      .catch(() => pool)
      .finally(() => {
        loading = null;
      });
    return loading;
  }

  // One good video, a bit more often the better ones, never one that's
  // already on the page.
  function pick() {
    const onPage = new Set([...document.querySelectorAll("[data-byt-id]")].map((c) => c.dataset.bytId));
    const free = pool.filter((it) => !used.has(it.id) && !onPage.has(it.id));
    if (!free.length) return null;
    const top = free.slice(0, 60);
    const weights = top.map((it) => Math.max(1, (it.verdict.score || 7) - 5) ** 2);
    let r = Math.random() * weights.reduce((a, b) => a + b, 0);
    let i = 0;
    while (i < top.length - 1 && (r -= weights[i]) > 0) i++;
    used.add(top[i].id);
    return top[i];
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // Peeling cuts the filtered card to the corner you see (below). It's made
  // whole again when you point away, and when the swap goes away under the
  // pointer, which sends no pointerleave.
  function uncut(card) {
    for (const part of card.children) if (part.style.clipPath) part.style.removeProperty("clip-path");
  }
  function takeOff(a) {
    const card = a.parentElement;
    a.remove();
    if (card) uncut(card);
  }

  // The hidden video, as its card knows it: "Filtered · Junk (2/10)",
  // then the reason, in data-byt-reason (ui.js filteredText).
  function fillPeek(peek, card, row) {
    const [head, reason] = (card.dataset.bytReason || "").split("\n");
    const kind = (head || "").replace(/^Filtered · /, "");
    const music = !kind && card.dataset.bytMusic === "1";
    const why = music ? "Your music switch hides music" : (reason || "").replace(/\.$/, "");
    // Grid: why it's hidden shares the first line, so the peek is never
    // taller than three lines; side list: it goes after the channel.
    const kicker = el("span", "byt-swap-kicker", row ? ["Hidden", music ? "Music" : kind].filter(Boolean).join(" · ") : "Hidden");
    if (!row && why) kicker.append(el("span", "byt-swap-why", ` · ${why}`));
    peek.classList.remove("tight");
    peek.replaceChildren(
      kicker,
      el("span", "byt-swap-title", card.dataset.bytTitle || "A filtered video"),
      el("span", "byt-swap-meta", row ? [card.dataset.bytChannel, why].filter(Boolean).join(" · ") : card.dataset.bytChannel || "")
    );
    // A row of short titles leaves little room: then one line of title.
    if (peek.getBoundingClientRect().bottom > card.getBoundingClientRect().bottom + 2) peek.classList.add("tight");
  }

  function build(card, it) {
    const r = card.getBoundingClientRect();
    // The list next to a video has wide, short cards: picture on the left.
    const row = r.width > r.height * 1.9;
    const a = el("a", "byt-swap");
    a.href = `/watch?v=${encodeURIComponent(it.id)}`;
    a.dataset.layout = row ? "row" : "grid";
    a.dataset.bytSwapId = it.id;
    const thumb = el("span", "byt-swap-thumb");
    const img = el("img");
    img.alt = "";
    img.src = `https://i.ytimg.com/vi/${encodeURIComponent(it.id)}/mqdefault.jpg`;
    img.addEventListener("error", () => img.remove());
    thumb.append(img);
    if (it.durationText) thumb.append(el("span", "byt-swap-time", it.durationText));
    const text = el("span", "byt-swap-text");
    text.append(el("span", "byt-swap-title", it.title));
    text.append(el("span", "byt-swap-meta", [it.channel, "from your library"].filter(Boolean).join(" · ")));
    // While the corner is peeled back, this text turns into the hidden
    // video's own, so you can decide whether to bring it back (Tom picked
    // "Peek", 2026-12-23). Filled in when you point, as scores change.
    const peek = el("span", "byt-swap-peek");
    peek.setAttribute("aria-hidden", "true");
    text.append(peek);
    const why = (card.dataset.bytReason || "").split("\n")[0];
    // The good video lies over the filtered one like a page with its
    // top-right corner folded over in green: the sign that Sprout put it
    // there. Pointing at the corner peels the page back to the filtered
    // video underneath, with a button to bring it back (hide.css).
    const box = el("span", "byt-swap-box");
    const pic = el("span", "byt-swap-pic");
    const fold = el("span", "byt-swap-fold");
    fold.append(el("span", "byt-swap-flap"));
    pic.append(thumb, fold);
    const corner = el("span", "byt-swap-corner");
    corner.title = why ? `Swapped in for: ${why.replace(/^Filtered · /, "")}` : "Swapped in for a filtered video";
    const back = el("button", "byt-swap-back", "Bring it back");
    back.type = "button";
    back.title = "Show the filtered video instead";
    back.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      card.dataset.bytSwapped = "off";
      takeOff(a);
      if (card.dataset.bytVerdict === "junk") card.dataset.bytVerdict = "revealed";
      else delete card.dataset.bytMusic; // music the switch hides: show this one
    });
    corner.append(back);
    // How far the page peels: its whole height, so the right half of the
    // picture shows what's underneath. Measured here, as cards change size.
    corner.addEventListener("pointerenter", () => {
      fillPeek(peek, card, row);
      const b = box.getBoundingClientRect();
      const size = Math.round(b.height);
      a.style.setProperty("--byt-fold-peel", `${size}px`);
      // Only the peeled corner of the filtered card shows, whatever its
      // parts are: each is cut to that corner, measured from its own box.
      for (const part of card.children) {
        // The hidden video's badge isn't cut: it moves onto the peeled
        // half instead (hide.css).
        if (part === a || part.classList.contains("byt-badge")) continue;
        const r = part.getBoundingClientRect();
        const x = Math.round(b.right - r.left);
        const y = Math.round(b.top - r.top);
        part.style.clipPath = `polygon(${x - size}px ${y}px, ${x}px ${y}px, ${x}px ${y + size}px)`;
      }
    });
    corner.addEventListener("pointerleave", () => uncut(card));
    corner.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    box.append(pic, corner);
    a.append(box, text);
    // The same badge as everywhere else, so you know why it's good.
    if (settings.showScores && globalThis.BYT_UI && BYT_UI.renderBadge) {
      Object.assign(thumb.dataset, { bytVerdict: "keep", bytHomeId: it.id, bytTitle: it.title, bytChannel: it.channel || "" });
      try {
        BYT_UI.renderBadge(thumb, it.verdict);
      } catch (e) {
        /* no badge then */
      }
    }
    // Not in the capture phase: that would stop "Bring it back" from ever hearing its click.
    a.addEventListener("click", (e) => e.stopPropagation());
    return a;
  }

  function swapAll() {
    if (!settings.swapFiltered) return;
    if (!pool.length) return;
    // Music only: a swap would bring in a video that isn't music.
    if (settings.musicMode === "only") return;
    for (const card of document.querySelectorAll(FILTERED)) {
      if (card.dataset.bytSwapped) continue;
      const r = card.getBoundingClientRect();
      if (r.width < 120 || r.height < 60) continue; // too small to fit a card
      const it = pick();
      if (!it) return;
      card.dataset.bytSwapped = "1";
      card.append(build(card, it));
    }
    // A card that's no longer filtered (raised, or shown) loses its swap.
    for (const a of document.querySelectorAll(".byt-swap")) {
      const card = a.parentElement;
      if (card && !card.matches(FILTERED)) {
        takeOff(a);
        if (card.dataset.bytSwapped === "1") delete card.dataset.bytSwapped;
      }
    }
  }

  let queued = false;
  function soon() {
    if (queued) return;
    queued = true;
    setTimeout(async () => {
      queued = false;
      if (!settings.swapFiltered || settings.musicMode === "only") return clearAll();
      await loadPool();
      swapAll();
    }, 250);
  }
  function clearAll() {
    for (const a of document.querySelectorAll(".byt-swap")) takeOff(a);
    for (const c of document.querySelectorAll("[data-byt-swapped]")) delete c.dataset.bytSwapped;
  }

  // Cards turn filtered when their score arrives: watch for that only
  // (attributes, not every change on the page).
  new MutationObserver(soon).observe(document.documentElement, {
    subtree: true,
    attributes: true,
    attributeFilter: ["data-byt-verdict", "data-byt-soft"],
  });
  // Blur / Hide and the music switch are classes on <html> only.
  new MutationObserver(soon).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  // A new page in YouTube's app: start over with fresh picks.
  document.addEventListener("yt-navigate-finish", () => {
    used.clear();
    soon();
  });

  if (typeof browser !== "undefined" && browser.storage) {
    browser.storage.sync.get(null).then((s) => {
      settings = BYT.withDefaults(s);
      soon();
    });
    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== "sync") return;
      const next = { ...settings };
      for (const [k, c] of Object.entries(changes)) next[k] = c.newValue;
      settings = BYT.withDefaults(next);
      soon();
    });
  }

  globalThis.BYT_SWAP = { pick, build, loadPool };
})();
