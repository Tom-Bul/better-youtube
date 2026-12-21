/* global browser */
// What Better YouTube draws on YouTube itself: the score badge on each
// video, the "why it was filtered" text, and the small status chip.
// Scoring lives elsewhere (ai-content.js, background.js); this file only
// turns a verdict into something readable.

(function (root) {
  // How each kind of video looks on its badge. Kinds come from the
  // engine (BYT_FILTER.KINDS); the band picks the colour in hide.css.
  const KIND_LOOK = {
    junk: { icon: "🚫", name: "junk", band: "junk", about: "Rage-bait, drama, clickbait or empty filler." },
    light: { icon: "🍿", name: "fun", band: "neutral", about: "Entertainment: fine in moderation." },
    gaming: { icon: "🎮", name: "gaming", band: "neutral", about: "Games: fine in moderation." },
    news: { icon: "📰", name: "news", band: "neutral", about: "News and commentary." },
    learn: { icon: "📚", name: "learning", band: "good", about: "Teaches a skill or explains something." },
    deep: { icon: "🎓", name: "deep dive", band: "good", about: "A lecture, documentary or long, thoughtful conversation." },
    music: { icon: "🎵", name: "music", band: "music", about: "Music." },
  };

  // The kind of a verdict. Rules and the word model give numbers only:
  // clear junk counts as junk, the rest keeps its number.
  function kindOf(v) {
    if (v.music) return "music";
    if (v.kind && KIND_LOOK[v.kind]) return v.kind;
    if (v.quick !== "old model" && typeof v.score === "number" && v.score <= 2) return "junk";
    return null;
  }

  // Colour band, shared with hide.css through data-band.
  function band(v) {
    if (v.user === "good") return "good";
    if (v.user === "junk") return "junk";
    const k = kindOf(v);
    if (k) return KIND_LOOK[k].band;
    if (v.score >= 6) return "good";
    if (v.score >= 4) return "neutral";
    return "junk";
  }

  // Short text on the badge: an icon and a word, not a number.
  // A trailing "?" marks a guess the AI hasn't confirmed yet.
  function label(v) {
    if (v.user) return v.user === "good" ? "👍 kept" : "👎 junk";
    const k = kindOf(v);
    const guess = v.quick ? "?" : "";
    const tick = v.deep ? " ✓" : "";
    if (k === "music") return "🎵";
    // Tom wants the number too, for now: "📚 learning · 7".
    if (k) {
      // A guess shows as "~7".
      const n = typeof v.score === "number" ? ` · ${v.quick ? "~" : ""}${v.score}` : guess;
      return `${KIND_LOOK[k].icon} ${KIND_LOOK[k].name}${n}${tick}`;
    }
    if (v.quick === "words" && v.score >= 6) return "✨ worth it?";
    if (v.quick) return `~${v.score}`;
    return `${v.score}/10${tick}`;
  }

  // Name used in sentences ("Filtered · junk").
  function kindName(v) {
    const k = kindOf(v);
    return k ? `${KIND_LOOK[k].name} (${v.score}/10)` : `${v.score}/10`;
  }

  // Plain-language reason, used in the badge tooltip and on blurred cards.
  function why(v) {
    if (v.user) return v.user === "good" ? "You marked this worth watching." : "You marked this as junk.";
    if (v.music) return "Music. Only filtered on Growth only.";
    const reason = v.quick === "rule" || v.rule ? v.reason || v.rule : "";
    if (reason) return cap(reason) + ".";
    if (v.quick === "old model") return "Scored by your previous AI model. The current one will check it.";
    if (v.quick) return "Quick guess from the words in the title. The AI will check it.";
    if (v.fromChannel) return "Scored from this channel's other videos.";
    const k = kindOf(v);
    if (k) return KIND_LOOK[k].about;
    return v.score < 4 ? "Rated low by your local AI." : "Rated by your local AI.";
  }

  // True when this content script outlived its extension (updated or
  // reloaded in about:debugging) and can no longer reach the background.
  function isStale(error) {
    let gone = false;
    try {
      gone = typeof browser !== "undefined" && !browser.runtime.id;
    } catch (e) {
      gone = true;
    }
    return gone || /receiving end does not exist|can't reach the extension's background|extension context invalidated/i.test(String(error));
  }

  const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);

  function tooltip(v) {
    const k = kindOf(v);
    const head = k ? cap(KIND_LOOK[k].name) + (v.quick ? " (guess)" : "") : `${v.quick ? "About " : ""}${v.score}/10`;
    const depth = v.deep
      ? "\nChecked in full: video page, start of the transcript and thumbnail."
      : v.checking
      ? "\nFull check running…"
      : "";
    return `${head}: ${why(v)}${depth}\n👍 / 👎 to correct it.`;
  }

  // Text on a filtered card when "Blur" is chosen (or while peeking).
  function filteredText(v) {
    return `Filtered · ${kindName(v)}\n${why(v)}\nClick to show`;
  }

  function ensureBadge(card) {
    let badge = card.querySelector(":scope > .byt-badge");
    // A badge from an older version (e.g. a tab left open across an
    // update) has different markup: replace it.
    if (badge && !badge.querySelector(":scope > .byt-badge-score")) {
      badge.remove();
      badge = null;
    }
    if (!badge) {
      badge = document.createElement("div");
      badge.className = "byt-badge";
      const text = document.createElement("span");
      text.className = "byt-badge-score";
      const votes = document.createElement("span");
      votes.className = "byt-badge-votes";
      for (const [vote, icon, title] of [
        ["good", "👍", "Worth watching: keep videos like this"],
        ["junk", "👎", "Junk: filter videos like this"],
      ]) {
        const b = document.createElement("button");
        b.type = "button";
        b.dataset.vote = vote;
        b.title = title;
        b.setAttribute("aria-label", title);
        b.textContent = icon;
        votes.append(b);
      }
      badge.append(text, votes);
      card.append(badge);
    }
    return badge;
  }

  // Changes the badge's words with a smooth width change and a fade, so
  // "scoring" turning into "📚 learning · 7" (or ~7 into 8 ✓) doesn't pop.
  function setLabel(badge, text) {
    const span = badge.firstChild;
    if (span.textContent === text) return;
    const animate = badge.isConnected && span.textContent && typeof badge.animate === "function" && badge.offsetWidth;
    const from = animate ? badge.offsetWidth : 0;
    span.textContent = text;
    if (!animate) return;
    const to = badge.offsetWidth;
    const ease = "cubic-bezier(0.2, 0.8, 0.2, 1)";
    if (from !== to) {
      badge.animate([{ width: `${from}px` }, { width: `${to}px` }], { duration: 280, easing: ease });
    }
    span.animate(
      [
        { opacity: 0, transform: "translateY(3px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 260, easing: ease }
    );
  }

  // A video that's on the page but not scored yet: a small pill with a
  // spinner, which grows into the real badge when the score arrives.
  function renderPending(card) {
    const badge = ensureBadge(card);
    if (badge.dataset.loading === "1") return;
    badge.dataset.loading = "1";
    badge.dataset.band = "";
    badge.dataset.quick = "";
    badge.dataset.user = "";
    badge.title = "Scoring this video…";
    badge.firstChild.textContent = "";
  }

  // The spinner pill opens outward, both ways, into the finished badge,
  // while its colour fades from dark to the band's colour (hide.css).
  function growFromPending(badge, text) {
    const pill = badge.isConnected && badge.offsetWidth ? badge.getBoundingClientRect() : null;
    badge.dataset.loading = "";
    badge.firstChild.textContent = text;
    if (!pill || typeof badge.animate !== "function") return;
    const done = badge.getBoundingClientRect();
    const left = Math.max(0, Math.min(done.width - pill.width, pill.left - done.left));
    const right = Math.max(0, done.width - left - pill.width);
    const ease = "cubic-bezier(0.2, 0.8, 0.2, 1)";
    badge.animate(
      [{ clipPath: `inset(0 ${right}px 0 ${left}px round 11px)` }, { clipPath: "inset(0 0 0 0 round 11px)" }],
      { duration: 420, easing: ease }
    );
    badge.firstChild.animate([{ opacity: 0 }, { opacity: 0, offset: 0.35 }, { opacity: 1 }], { duration: 420, easing: "ease-out" });
  }

  function renderBadge(card, v) {
    const badge = ensureBadge(card);
    if (badge.dataset.loading === "1") growFromPending(badge, label(v));
    else setLabel(badge, label(v));
    badge.title = tooltip(v);
    badge.dataset.band = band(v);
    badge.dataset.quick = v.quick ? "1" : "";
    badge.dataset.user = v.user || "";
    badge.dataset.checking = v.checking && !v.deep ? "1" : "";
  }

  // Status chip in the bottom-right corner. Small by default; hover for
  // details. In "Hide" mode a click peeks at what was filtered.
  function renderStatus({ enabled, stats, waitingSince, busy, filterMode }) {
    let chip = document.getElementById("byt-status");
    if (!enabled) {
      if (chip) chip.remove();
      document.documentElement.classList.remove("byt-peek");
      return;
    }
    if (!chip) {
      chip = document.createElement("button");
      chip.type = "button";
      chip.id = "byt-status";
      const main = document.createElement("span");
      main.className = "byt-status-main";
      const more = document.createElement("span");
      more.className = "byt-status-more";
      chip.append(main, more);
      chip.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (chip.dataset.stale === "1") return location.reload();
        if (chip.dataset.mode !== "hide" || chip.dataset.state === "error") return;
        document.documentElement.classList.toggle("byt-peek");
        root.BYT_UI.lastStatus && renderStatus(root.BYT_UI.lastStatus);
      });
      (document.body || document.documentElement).append(chip);
    }
    root.BYT_UI.lastStatus = { enabled, stats, waitingSince, busy, filterMode };
    const [main, more] = chip.children;
    chip.dataset.mode = filterMode;
    if (stats.error && isStale(stats.error)) {
      // This page still runs an extension version that was replaced or
      // removed; only a reload connects it to the current one.
      chip.dataset.state = "error";
      chip.dataset.stale = "1";
      main.textContent = "Better YouTube was updated";
      more.textContent = "Click to reload this page.";
      return;
    }
    chip.dataset.stale = "";
    if (stats.error) {
      chip.dataset.state = "error";
      main.textContent = "AI offline";
      more.textContent = `${stats.error}. Rules still work. Open the Better YouTube panel to fix it.`;
      return;
    }
    const peeking = document.documentElement.classList.contains("byt-peek");
    const wait = waitingSince ? Math.round((Date.now() - waitingSince) / 1000) : 0;
    chip.dataset.state = busy ? "busy" : "ok";
    main.textContent = stats.hidden ? `${stats.hidden} filtered` : "All clear";
    const parts = [`${stats.scored} scored`];
    if (stats.quick) parts.push(`${stats.quick} quick guesses`);
    if (waitingSince) parts.push(`AI thinking ${wait}s`);
    else if (busy) parts.push("scoring…");
    if (filterMode === "hide" && stats.hidden) parts.push(peeking ? "click to hide them again" : "click to peek");
    more.textContent = parts.join(" · ");
    chip.dataset.peek = peeking ? "1" : "";
  }

  const api = { renderPending, KIND_LOOK, kindOf, kindName, isStale, band, label, why, tooltip, filteredText, renderBadge, renderStatus, lastStatus: null };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT_UI = api;
})(globalThis);
