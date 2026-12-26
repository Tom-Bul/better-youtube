/* global BYT_ACCOUNT, BYT_MUSICKIND, browser */
// What Better YouTube draws on YouTube itself: the score badge on each
// video, the "why it was filtered" text, and the small status chip.
// Scoring lives elsewhere (ai-content.js, background.js); this file only
// turns a verdict into something readable.

(function (root) {
  // How each kind of video looks on its badge. Kinds come from the
  // engine (BYT_FILTER.KINDS); the band picks the colour in hide.css.
  const KIND_LOOK = {
    junk: { name: "junk", band: "junk", about: "Rage-bait, drama, clickbait or empty filler." },
    light: { name: "fun", band: "neutral", about: "Films, games and comedy, for a break." },
    news: { name: "news", band: "neutral", about: "What just happened." },
    learn: { name: "learn", band: "good", about: "Explains how something works." },
    make: { name: "make", band: "good", about: "Shows how it's done, so you can try it." },
    think: { name: "think", band: "good", about: "Ideas to chew on: philosophy, psychology, how to live." },
    music: { name: "music", band: "music", about: "Music." },
  };

  // Line icons drawn in the badge's coloured chip (24x24 grid, stroked).
  const ICONS = {
    learn: ["M2 5h6.5A3.5 3.5 0 0112 8.5V20a2.5 2.5 0 00-2.5-2.5H2z", "M22 5h-6.5A3.5 3.5 0 0012 8.5V20a2.5 2.5 0 012.5-2.5H22z"],
    news: ["M4 5h12v14H6a2 2 0 01-2-2z", "M16 9h4v8a2 2 0 01-2 2", "M7.5 9h5", "M7.5 12.5h5", "M7.5 16h3"],
    light: ["M12 3a9 9 0 100 18 9 9 0 000-18z", "M8 14a4.5 4.5 0 008 0", "M9 9.5h.01", "M15 9.5h.01"],
    // A wrench: something being built or fixed.
    make: ["M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.8-3.8a6 6 0 01-7.9 7.9l-6.9 6.9a2.1 2.1 0 01-3-3l6.9-6.9a6 6 0 017.9-7.9z"],
    // A light bulb: an idea.
    think: ["M9 18h6", "M10 21.5h4", "M9 18v-1.5c0-.9-.4-1.6-1.1-2.2a6.2 6.2 0 118.2 0c-.7.6-1.1 1.3-1.1 2.2V18"],
    music: ["M9 18V5l11-2v13", "M6 21a3 3 0 100-6 3 3 0 000 6z", "M17 19a3 3 0 100-6 3 3 0 000 6z"],
    junk: ["M12 3a9 9 0 100 18 9 9 0 000-18z", "M5.6 5.6l12.8 12.8"],
    hidden: [
      "M3 3l18 18", "M10.6 5.1A10 10 0 0112 5c5 0 9 4.5 10 7a13 13 0 01-2.6 3.6",
      "M6.6 6.6A13 13 0 002 12c1 2.5 5 7 10 7a9.8 9.8 0 005.4-1.6", "M9.9 9.9a3 3 0 004.2 4.2",
    ],
    worth: ["M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z", "M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"],
  };

  // Which icon a badge shows: a kind, "hidden", "worth", or "" (a plain
  // score, shown as a dot in the band's colour).
  function iconOf(v) {
    if (isHidden(v)) return "hidden";
    const k = kindOf(v);
    if (k) return k;
    if (v.quick === "words" && v.score >= 6) return "worth";
    return "";
  }

  // The coloured round chip with a line icon, e.g. for "learn".
  function iconChip(key) {
    const chip = document.createElement("span");
    chip.className = "byt-badge-icon";
    setIcon(chip, key);
    return chip;
  }
  function setIcon(chip, key) {
    if (chip.dataset.icon === key) return;
    chip.dataset.icon = key;
    chip.textContent = "";
    if (!ICONS[key]) return;
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    for (const d of ICONS[key]) {
      const path = document.createElementNS(NS, "path");
      path.setAttribute("d", d);
      svg.append(path);
    }
    chip.append(svg);
  }

  // The kind of a verdict. Rules and the word model give numbers only:
  // clear junk counts as junk, the rest keeps its number.
  function kindOf(v) {
    if (v.music) return "music";
    if (v.kind && KIND_LOOK[v.kind]) return v.kind;
    // Older kinds, in case one slips past the engine's renaming.
    if (v.kind === "gaming") return "light";
    if (v.kind === "deep") return "learn";
    if (v.quick !== "old model" && typeof v.score === "number" && v.score <= 2) return "junk";
    return null;
  }

  // What the person did to a video (verdict.user). "good"/"junk" are
  // the old 👍/👎 votes, kept as they were.
  const USER_WHY = {
    up: "You raised this score.",
    down: "You lowered this score.",
    kind: "You set the category.",
    hide: "You hid this video.",
    good: "You liked this video.",
    junk: "You hid this video.",
  };
  const isHidden = (v) => v.user === "hide" || v.user === "junk";

  // Colour band, shared with hide.css through data-band.
  function band(v) {
    if (isHidden(v)) return "junk";
    const k = kindOf(v);
    if (k) return KIND_LOOK[k].band;
    if (v.score >= 6) return "good";
    if (v.score >= 4) return "neutral";
    return "junk";
  }

  // The badge's colour follows the score on a smooth scale: red at 1,
  // amber in the middle, green at 10, so a 7 and a 9 look different.
  // Music is violet; hidden videos and unknown scores are slate.
  function tone(v) {
    if (kindOf(v) === "music") return "#6a4fb3";
    if (isHidden(v) || typeof v.score !== "number") return "#5b6470";
    const s = Math.max(1, Math.min(10, v.score));
    const hue = Math.round(4 + ((s - 1) / 9) * 140);
    return `hsl(${hue} 50% 34%)`;
  }

  // The two AIs, by the names people see. Real model names live under
  // Advanced in the panel.
  const SCOUT = "Scout";
  const SAGE = "Sage";

  // Which AI scored it: "scout" (the quick AI), "sage" (the deeper AI
  // checked it again), "shared" (other people's Sprouts) or "" (a guess, a
  // rule or a channel guess).
  function markOf(v) {
    if (v.quick === "shared") return "shared";
    // Your − or +: the AI that scored it before you, if any did. (A video
    // from the shared list had only other people's score.)
    if ((v.user === "up" || v.user === "down") && "ai" in v) return v.ai ? markOf(v.ai) : "";
    if (v.refined) return "sage";
    if (v.quick || v.rule || v.fromChannel || isHidden(v) || v.user === "kind") return "";
    return "scout";
  }

  // Scout: a plain check. Sage: a check on a solid round seal.
  // Shared: two people.
  const MARK_PATHS = {
    scout: ["M5 12.5l4.5 4.5L19 7.5"],
    sage: ["M7.5 12.3l3 3 6-6.3"],
    shared: ["M9 11a3.2 3.2 0 1 0 0-6.4A3.2 3.2 0 0 0 9 11z", "M3 19.5c.5-3.2 2.8-5 6-5s5.5 1.8 6 5", "M16 5a3.2 3.2 0 0 1 0 5.7", "M17.8 14.9c1.8.7 2.9 2.3 3.2 4.6"],
  };
  function setMark(span, key) {
    if (span.dataset.mark === key) return;
    span.dataset.mark = key;
    span.textContent = "";
    if (!MARK_PATHS[key]) return;
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    if (key === "sage") {
      const c = document.createElementNS(NS, "circle");
      c.setAttribute("cx", "12");
      c.setAttribute("cy", "12");
      c.setAttribute("r", "10");
      c.setAttribute("class", "seal");
      svg.append(c);
    }
    for (const d of MARK_PATHS[key]) {
      const path = document.createElementNS(NS, "path");
      path.setAttribute("d", d);
      svg.append(path);
    }
    span.append(svg);
  }

  // Short text on the badge, next to its icon chip: "learn · 7".
  function label(v) {
    if (isHidden(v)) return "hidden";
    const k = kindOf(v);
    const guess = v.quick ? "?" : "";
    if (k === "music") return "music";
    // Tom wants the number too, for now: "learn · 7".
    if (k) {
      // A guess shows as "~7".
      const n = typeof v.score === "number" ? ` · ${v.quick ? "~" : ""}${v.score}` : guess;
      return `${KIND_LOOK[k].name}${n}`;
    }
    if (v.quick === "words" && v.score >= 6) return "worth it?";
    if (v.quick) return `~${v.score}`;
    return `${v.score}/10`;
  }

  // Name used in sentences ("Filtered · junk").
  function kindName(v) {
    const k = kindOf(v);
    return k ? `${KIND_LOOK[k].name} (${v.score}/10)` : `${v.score}/10`;
  }

  // Plain-language reason, used in the badge tooltip and on blurred cards.
  function why(v) {
    if (v.user && USER_WHY[v.user]) return USER_WHY[v.user];
    if (v.music) return "Music. Shown or hidden with the music switch in the top bar.";
    const reason = v.quick === "rule" || v.rule ? v.reason || v.rule : "";
    if (reason) return cap(reason) + ".";
    if (v.quick === "shared") return "From the shared list: other people's Sprouts found it worth watching. Your own AI's score or your own mark takes its place.";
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

  // What Scout said before Sage changed its mind.
  function earlier(v) {
    const f = v.fast;
    if (f == null || f === "") return "";
    const was = typeof v.fastScore === "number" && v.fastScore !== v.score ? ` · ${v.fastScore}` : "";
    if (typeof f === "number") return f !== v.score ? ` ${SCOUT} first gave it ${f}.` : "";
    if (KIND_LOOK[f] && (f !== kindOf(v) || was)) return ` ${SCOUT} first said ${KIND_LOOK[f].name}${was}.`;
    return "";
  }

  // The AI's own score of a video you moved with − or +.
  function before(v) {
    const ai = v.ai || (v.aiScore != null ? { score: v.aiScore } : null);
    const who = ai && !ai.music && typeof ai.score === "number" ? { scout: SCOUT, sage: SAGE }[markOf(ai)] : "";
    return who ? `\n${who} gave it ${ai.score}.` : "";
  }

  function tooltip(v) {
    const k = kindOf(v);
    const head = k ? cap(KIND_LOOK[k].name) + (v.quick === "shared" ? " (from others)" : v.quick ? " (guess)" : "") : `${v.quick ? "About " : ""}${v.score}/10`;
    const by = v.user === "up" || v.user === "down"
      ? before(v)
      : v.refined
      ? `\nChecked again by ${SAGE}, the deeper AI.${earlier(v)}`
      : markOf(v) === "scout"
      ? `\nScored by ${SCOUT}, the quick AI${v.deep ? (v.page ? ", with the video page and thumbnail" : v.thumbnail ? ", with the thumbnail" : "") : ""}.`
      : "";
    const depth = v.checking && !v.refined ? `${by}\n${SAGE} is taking a closer look…` : by;
    return `${head}: ${why(v)}${depth}\nPoint at it for − / + and more.`;
  }

  // Text on a filtered card when "Blur" is chosen (or while peeking).
  function filteredText(v) {
    return `Filtered · ${kindName(v)}\n${why(v)}\nClick to show`;
  }

  // Music shows no score, so its − and + don't speak of one.
  const VOTE = { down: "Lower the score by 1", up: "Raise the score by 1" };
  const VOTE_MUSIC = { down: "Not your kind of music", up: "Your kind of music" };

  function ensureBadge(card) {
    let badge = card.querySelector(":scope > .byt-badge");
    // A badge from an older version (e.g. a tab left open across an
    // update) has different markup: replace it.
    if (badge && !badge.querySelector(":scope > .byt-badge-mark")) {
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
      for (const [act, icon, title] of [
        ["down", "−", VOTE.down],
        ["up", "+", VOTE.up],
        ["more", "⋯", "Hide, change category, more"],
      ]) {
        const b = document.createElement("button");
        b.type = "button";
        b.dataset.act = act;
        b.title = title;
        b.setAttribute("aria-label", title);
        b.textContent = icon;
        votes.append(b);
      }
      const mk = document.createElement("span");
      mk.className = "byt-badge-mark";
      badge.append(iconChip(""), text, mk, votes);
      card.append(badge);
    }
    return badge;
  }

  // Changes the badge's words with a smooth width change and a fade, so
  // a guess turning into "learn · 7" (or ~7 into 8) doesn't pop.
  const textOf = (badge) => badge.querySelector(":scope > .byt-badge-score");
  // "learn · 7": the number gets its own span, so the video page can show
  // it in the score's colour. The words read the same either way.
  function writeLabel(span, text) {
    const cut = text.indexOf(" · ");
    if (cut < 0) {
      span.textContent = text;
      return;
    }
    const sep = document.createElement("span");
    sep.className = "byt-badge-sep";
    sep.textContent = " · ";
    const num = document.createElement("span");
    num.className = "byt-badge-num";
    num.textContent = text.slice(cut + 3);
    span.replaceChildren(text.slice(0, cut), sep, num);
  }
  function setLabel(badge, text) {
    const span = textOf(badge);
    if (span.textContent === text) return;
    const animate = badge.isConnected && span.textContent && typeof badge.animate === "function" && badge.offsetWidth;
    const from = animate ? badge.offsetWidth : 0;
    writeLabel(span, text);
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
    delete card.dataset.bytLow;
    const badge = ensureBadge(card);
    if (badge.dataset.loading === "1") return;
    badge.dataset.loading = "1";
    badge.dataset.band = "";
    badge.dataset.quick = "";
    badge.dataset.user = "";
    badge.title = "Scoring this video…";
    badge.dataset.icon = "";
    textOf(badge).textContent = "";
  }

  // The spinner pill opens out to the right into the finished badge,
  // and the icon chip and words fade in.
  function growFromPending(badge, text) {
    const pill = badge.isConnected && badge.offsetWidth ? badge.getBoundingClientRect() : null;
    badge.dataset.loading = "";
    writeLabel(textOf(badge), text);
    if (!pill || typeof badge.animate !== "function") return;
    const done = badge.getBoundingClientRect();
    const left = Math.max(0, Math.min(done.width - pill.width, pill.left - done.left));
    const right = Math.max(0, done.width - left - pill.width);
    const ease = "cubic-bezier(0.2, 0.8, 0.2, 1)";
    badge.animate(
      [{ clipPath: `inset(0 ${right}px 0 ${left}px round 11px)` }, { clipPath: "inset(0 0 0 0 round 11px)" }],
      { duration: 420, easing: ease }
    );
    for (const part of [badge.firstChild, textOf(badge)]) {
      part.animate([{ opacity: 0 }, { opacity: 0, offset: 0.35 }, { opacity: 1 }], { duration: 420, easing: "ease-out" });
    }
  }

  function renderBadge(card, v) {
    const badge = ensureBadge(card);
    badge.bytVerdict = v;
    // Scored 5 or less, not music, and not raised or marked good by you:
    // quieter beside a learning video (hide.css, byt-watch-grow).
    const low = typeof v.score === "number" && v.score <= 5 && kindOf(v) !== "music" && !v.music && v.user !== "up" && v.user !== "good";
    if (low) card.dataset.bytLow = "1";
    else delete card.dataset.bytLow;
    const icon = iconOf(v);
    setIcon(badge.firstChild, icon);
    badge.dataset.icon = icon;
    badge.style.setProperty("--byt-tone", tone(v));
    const mk = badge.querySelector(":scope > .byt-badge-mark");
    setMark(mk, markOf(v));
    mk.title = "";
    if (badge.dataset.loading === "1") growFromPending(badge, label(v));
    else setLabel(badge, label(v));
    // The score on its own, for the video page's − (score) + stepper.
    const num = textOf(badge).querySelector(".byt-badge-num");
    const votes = badge.querySelector(":scope > .byt-badge-votes");
    // Without a category the words are "4/10"; music has no score.
    const bare = !kindOf(v) && !isHidden(v) && typeof v.score === "number" ? String(v.score) : "";
    if (votes) {
      votes.dataset.num = num ? num.textContent : bare;
      const music = kindOf(v) === "music";
      for (const [act, title] of Object.entries(music ? VOTE_MUSIC : VOTE)) {
        const b = votes.querySelector(`[data-act="${act}"]`);
        if (!b || b.title === title) continue;
        b.title = title;
        b.setAttribute("aria-label", title);
      }
    }
    badge.title = tooltip(v);
    badge.dataset.band = band(v);
    badge.dataset.quick = v.quick ? "1" : "";
    badge.dataset.user = v.user || "";
    badge.dataset.checking = v.checking && !v.deep ? "1" : "";
  }

  // ---------- Correcting a score ----------
  // −/+ nudge the score, ⋯ opens a menu. Every action says what it did in
  // a toast with Undo. The page that owns the card hears about the new
  // verdict through a "byt-verdict" event on document.

  const cardOf = (el) => el.closest("[data-byt-id], [data-byt-home-id]");
  function videoOf(card) {
    return {
      id: card.dataset.bytId || card.dataset.bytHomeId,
      title: card.dataset.bytTitle || "",
      channel: card.dataset.bytChannel || "",
    };
  }
  function verdictOf(card) {
    const badge = card.querySelector(":scope > .byt-badge");
    return (badge && badge.bytVerdict) || {};
  }

  async function send(message) {
    try {
      return await BYT_ACCOUNT.send(message);
    } catch (e) {
      return null;
    }
  }

  function publish(card, id, verdict) {
    if (card && card.isConnected) renderBadge(card, verdict);
    document.dispatchEvent(new CustomEvent("byt-verdict", { detail: { id, verdict } }));
  }

  const kindWord = (k) => (KIND_LOOK[k] ? KIND_LOOK[k].name : k);

  async function act(card, action, extra = {}) {
    closeMenu();
    const video = videoOf(card);
    const before = verdictOf(card);
    const answer = await send({ type: "adjust", video, action, ...extra });
    if (!answer || !answer.verdict) {
      toast("That isn't available yet in this version.");
      return;
    }
    const v = answer.verdict;
    publish(card, video.id, v);
    const who = video.channel || "this channel";
    const music = kindOf(v) === "music";
    const text = {
      up: music ? "Noted: your kind of music. Music has no score, so the badge stays the same." : `Raised to ${v.score}. Similar videos will rank a little higher.`,
      down: music ? "Noted: not your kind of music. To hide it, use ⋯." : `Lowered to ${v.score}. Similar videos will rank a little lower.`,
      hide: "Hidden. Only this video; nothing else changes.",
      hideChannel: `Hiding everything from ${who}. Other channels aren't affected.`,
      kind: extra.musicKind
        ? extra.musicKind === "other"
          ? "Moved to other music."
          : `Moved to ${globalThis.BYT_MUSICKIND ? BYT_MUSICKIND.nameOf(extra.musicKind) : extra.musicKind}. Other songs from this channel follow.`
        : `Moved to ${kindWord(v.kind || extra.kind)}. Similar videos will be sorted better.`,
      reset: "Back to the AI's score.",
    }[action === "nudge" ? (extra.delta > 0 ? "up" : "down") : action];
    toast(text, () => undo(card, video, action, before, extra));
  }

  async function undo(card, video, action, before, extra) {
    const answer =
      action === "hideChannel"
        ? await send({ type: "adjust", video, action: "unhideChannel", channel: video.channel })
        : await send({ type: "adjust", video, action: "restore", previous: before });
    const v = (answer && answer.verdict) || before;
    publish(card, video.id, v);
    toast("Undone.");
  }

  // ⋯ menu, opened under the badge.
  let openMenu = null;
  function closeMenu() {
    if (openMenu) openMenu.remove();
    openMenu = null;
  }
  function showMenu(card) {
    closeMenu();
    const v = verdictOf(card);
    const video = videoOf(card);
    const menu = document.createElement("div");
    menu.className = "byt-menu";
    menu.setAttribute("role", "menu");
    const item = (text, action, extra, cls) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `byt-menu-item${cls ? ` ${cls}` : ""}`;
      b.textContent = text;
      b.setAttribute("role", "menuitem");
      b.bytAction = [action, extra];
      return b;
    };
    menu.append(
      item("Hide this video", "hide"),
      item(video.channel ? `Hide all from ${video.channel}` : "Hide this channel", "hideChannel")
    );
    const head = document.createElement("div");
    head.className = "byt-menu-head";
    head.textContent = "Wrong category? It's really:";
    menu.append(head);
    const kinds = document.createElement("div");
    kinds.className = "byt-menu-kinds";
    for (const k of ["learn", "make", "think", "news", "light", "music", "junk"]) {
      const b = item(kindWord(k), "kind", { kind: k }, kindOf(v) === k ? "on" : "");
      b.dataset.icon = k;
      b.prepend(iconChip(k));
      kinds.append(b);
    }
    menu.append(kinds);
    // Music: which kind of music (musickind.js). The other songs from the
    // channel that the rules can't place follow your pick (home.js).
    const MK = globalThis.BYT_MUSICKIND;
    if (MK && kindOf(v) === "music") {
      const now = v.user && v.musicKind ? v.musicKind : MK.musicKind(video.title, video.channel);
      const mhead = document.createElement("div");
      mhead.className = "byt-menu-head";
      mhead.textContent = "Kind of music:";
      const list = document.createElement("div");
      list.className = "byt-menu-kinds byt-menu-music";
      for (const k of [...MK.KINDS.map((x) => x.key), "other"]) {
        list.append(item(k === "other" ? "Other" : MK.nameOf(k), "kind", { kind: "music", musicKind: k }, now === k ? "on" : ""));
      }
      menu.append(mhead, list);
    }
    if (v.user) menu.append(item("Back to the AI's score", "reset", {}, "quiet"));
    card.append(menu);
    openMenu = menu;
    placeMenu(menu, card);
  }
  // On top of the page (a popover), under the badge: the rows and the small
  // cards on the Sprout page cut off whatever sticks out of them. It moves
  // up when there's no room below, and still scrolls with the page.
  function placeMenu(menu, card) {
    const badge = card.querySelector(":scope > .byt-badge");
    if (!menu.showPopover || !badge) return;
    menu.popover = "manual";
    menu.showPopover();
    const at = badge.getBoundingClientRect();
    const left = Math.max(8, Math.min(at.left, document.documentElement.clientWidth - menu.offsetWidth - 8));
    // Under the badge; above it when there's no room below, so it doesn't lie
    // over the badge and the buttons next to it.
    const below = at.bottom + 6;
    const above = at.top - menu.offsetHeight - 6;
    const last = innerHeight - menu.offsetHeight - 8;
    const top = below > last && above >= 8 ? above : Math.max(8, Math.min(below, last));
    menu.style.left = `${left + scrollX}px`;
    menu.style.top = `${top + scrollY}px`;
  }

  if (typeof document !== "undefined") {
    document.addEventListener(
      "click",
      (e) => {
        const target = e.target;
        const entry = target.closest && target.closest(".byt-menu-item");
        if (entry && entry.bytAction) {
          e.preventDefault();
          e.stopPropagation();
          const card = cardOf(entry);
          if (card) act(card, ...entry.bytAction);
          return;
        }
        if (target.closest && target.closest(".byt-menu")) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        const button = target.closest && target.closest(".byt-badge [data-act]");
        if (!button) {
          if (openMenu && !(target.closest && target.closest(".byt-menu"))) closeMenu();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        const card = cardOf(button);
        if (!card) return;
        if (button.dataset.act === "more") return openMenu && openMenu.parentElement === card ? closeMenu() : showMenu(card);
        act(card, "nudge", { delta: button.dataset.act === "up" ? 1 : -1 });
      },
      true
    );
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeMenu();
    });
  }

  // Bottom-centre message with an optional Undo.
  let toastTimer = null;
  function toast(text, onUndo) {
    let el = document.getElementById("byt-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "byt-toast";
      el.setAttribute("role", "status");
      (document.body || document.documentElement).append(el);
    }
    el.textContent = "";
    const span = document.createElement("span");
    span.textContent = text;
    el.append(span);
    if (onUndo) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "Undo";
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.classList.remove("on");
        onUndo();
      });
      el.append(b);
    }
    el.classList.remove("on");
    el.style.bottom = "";
    // Never over the video page's badge: a second click on + would hit this.
    const badge = document.getElementById("byt-watch-badge");
    const b = badge && badge.getBoundingClientRect();
    const t = el.getBoundingClientRect(); // also restarts the slide-in
    if (b && b.width && b.bottom > t.top - 32 && b.top < innerHeight && b.right > t.left - 8 && b.left < t.right + 8) {
      el.style.bottom = `${Math.round(innerHeight - b.top + 12)}px`;
      void el.offsetWidth;
    }
    el.classList.add("on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("on"), onUndo ? 7000 : 3000);
  }

  // Status chip in the bottom-right corner. Small by default; hover for
  // details. In "Hide" mode a click peeks at what was filtered.
  // Whether the bigger model is double-checking right now (it isn't tied
  // to a tab, so we ask the background now and then).
  // Sage's line in the pill: what it's doing, in plain words.
  let sageLine = "";
  let scoutWasBusy = false;
  let reviewTimer = null;
  function sageText(r) {
    if (!r || !r.on) return "";
    // Not downloaded, or no memory for it: then it isn't "waiting". Said out
    // loud, or you'd wonder why it never wakes up (Tom, 2026-12-24); the panel
    // says what to do, and turning Sage off there takes the line away. With
    // Ollama itself out of reach, the pill already says that.
    if (r.installed === false) return r.problem ? "" : `${SAGE} isn't downloaded yet`;
    if (r.noRoom) return `${SAGE} is resting: too little free memory`;
    const left = typeof r.left === "number" && r.left > 0 ? ` · ${r.left} to go` : "";
    const phase = r.phase || (r.running ? "working" : "");
    if (phase === "loading") return `${SAGE} is waking up…`;
    if (phase === "working") return `${SAGE} is double-checking videos${left}`;
    if (phase === "waiting" && r.left > 0) {
      if (typeof r.startsInMs === "number" && r.startsInMs > 0) return `${SAGE} starts in ${Math.ceil(r.startsInMs / 1000)} s${left}`;
      return `${SAGE} waits for ${SCOUT} to finish${left}`;
    }
    return "";
  }
  async function pollReview() {
    let r = null;
    try {
      r = await BYT_ACCOUNT.send({ type: "reviewStatus" });
    } catch (e) {
      r = null;
    }
    const line = sageText(r);
    // Check often while Sage is about to start or loading, else now and then.
    const soon = r && (r.phase === "waiting" || r.phase === "loading");
    clearTimeout(reviewTimer);
    reviewTimer = setTimeout(pollReview, soon ? 5000 : 20000);
    if (line !== sageLine) {
      sageLine = line;
      if (root.BYT_UI.lastStatus) renderStatus(root.BYT_UI.lastStatus);
    }
  }

  // Writes only what changed: replacing text, even with the same words,
  // counts as a page change, and the scanner answers every page change.
  function put(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function renderStatus({ enabled, stats, waitingSince, busy, filterMode }) {
    // No spinners on videos that nothing is going to score (hide.css).
    document.documentElement.classList.toggle("byt-ai-off", !!(enabled && stats.error));
    if (enabled && !reviewTimer && typeof browser !== "undefined") {
      reviewTimer = setTimeout(pollReview, 0);
    }
    let chip = document.getElementById("byt-status");
    if (!enabled) {
      if (chip) chip.remove();
      document.documentElement.classList.remove("byt-peek");
      return;
    }
    // A chip from an older version has different markup: replace it.
    if (chip && !chip.querySelector(".byt-status-text")) {
      chip.remove();
      chip = null;
    }
    if (!chip) {
      chip = document.createElement("button");
      chip.type = "button";
      chip.id = "byt-status";
      const main = document.createElement("span");
      main.className = "byt-status-main";
      const more = document.createElement("span");
      more.className = "byt-status-more";
      const text = document.createElement("span");
      text.className = "byt-status-text";
      text.append(main, more);
      chip.append(text);
      chip.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (chip.dataset.stale === "1") return location.reload();
        if (chip.dataset.clickable !== "1") return;
        document.documentElement.classList.toggle("byt-peek");
        root.BYT_UI.lastStatus && renderStatus(root.BYT_UI.lastStatus);
      });
      (document.body || document.documentElement).append(chip);
    }
    root.BYT_UI.lastStatus = { enabled, stats, waitingSince, busy, filterMode };
    const main = chip.querySelector(".byt-status-main");
    const more = chip.querySelector(".byt-status-more");
    chip.dataset.mode = filterMode;
    if (stats.error && isStale(stats.error)) {
      // This page still runs an extension version that was replaced or
      // removed; only a reload connects it to the current one.
      chip.dataset.state = "error";
      chip.dataset.stale = "1";
      put(main, "Sprout was updated");
      put(more, "Click to reload this page.");
      return;
    }
    chip.dataset.stale = "";
    if (stats.error) {
      chip.dataset.state = "error";
      chip.dataset.clickable = "";
      put(main, "AI is off, quick rules only");
      put(more, "Open the Sprout panel to fix it");
      chip.title = `Sprout: ${stats.error}`;
      return;
    }
    // One plain sentence about this page, and on hover what a click does.
    const peeking = document.documentElement.classList.contains("byt-peek");
    const wait = waitingSince ? Math.round((Date.now() - waitingSince) / 1000) : 0;
    // Only cards you could see count: hidden tab panels never get scored.
    const sorting =
      typeof document !== "undefined"
        ? [...document.querySelectorAll('[data-byt-verdict="pending"]')].filter((c) => c.offsetWidth > 0).length
        : 0;
    const n = stats.hidden;
    const videos = (k) => `${k} video${k === 1 ? "" : "s"}`;
    chip.dataset.state = busy || sorting ? "busy" : "ok";
    const songs = stats.music || 0; // hidden by the music switch
    chip.dataset.count = String((n || 0) + songs);
    chip.dataset.clickable = filterMode === "hide" && n ? "1" : "";
    let mainText = "Nothing hidden here";
    let moreText = "No junk on this page so far";
    if (peeking && n) {
      mainText = `Showing ${videos(n)} that were hidden`;
      moreText = "Click to hide them again";
    } else if (n) {
      mainText = filterMode === "hide" ? `${videos(n)} hidden` : `${videos(n)} blurred`;
      moreText = filterMode === "hide" ? "Click to see them" : "Click a blurred video to watch it anyway";
    }
    if (songs && !peeking) {
      if (n) mainText = `${mainText} · ${songs} music`;
      else {
        mainText = `${songs} music ${songs === 1 ? "video" : "videos"} hidden`;
        moreText = "The music switch at the top hides them";
      }
    }
    if (sorting || busy) {
      const what = sorting ? `${SCOUT} is sorting ${videos(sorting)}…` : `${SCOUT} is sorting new videos…`;
      if (n) moreText = wait > 10 ? `${what} Your AI is busy.` : what;
      else {
        mainText = what;
        moreText = wait > 10 ? "Your AI is busy, this can take a moment" : "Junk will be hidden as it's found";
      }
    }
    put(main, mainText);
    put(more, moreText);
    chip.title = "Sprout";
    // A quiet second line while the bigger model works in the background.
    const review = chip.querySelector(".byt-status-review") || document.createElement("span");
    if (!review.parentNode) {
      review.className = "byt-status-review";
      chip.querySelector(".byt-status-text").append(review);
    }
    // Scout goes first: while it sorts new videos, Sage pauses, so its
    // line steps aside. When Scout is done, ask straight away whether
    // Sage is back at work, rather than waiting for the next check.
    const scoutBusy = !!(busy || sorting);
    if (scoutBusy !== scoutWasBusy) {
      scoutWasBusy = scoutBusy;
      clearTimeout(reviewTimer);
      reviewTimer = setTimeout(pollReview, scoutBusy ? 0 : 1500);
    }
    put(review, sageLine);
    review.hidden = !sageLine || scoutBusy;
    chip.dataset.peek = peeking ? "1" : "";
  }

  // A light "thumb" that slides under the chosen button of a segmented
  // control with a soft spring, stretching the way it travels (the feel
  // of the music switch). Controls that are rebuilt keep their last spot
  // under `key`, so the thumb still travels from where it was.
  const thumbSpots = new Map();
  function springThumb(container, key) {
    const on = container.querySelector(":scope > .on");
    let thumb = container.querySelector(":scope > .byt-thumb");
    if (!thumb) {
      thumb = document.createElement("span");
      thumb.className = "byt-thumb";
      thumb.setAttribute("aria-hidden", "true");
      container.prepend(thumb);
    }
    if (!on) {
      thumb.hidden = true;
      return;
    }
    thumb.hidden = false;
    const to = { x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight };
    const from = thumbSpots.get(key) || (thumb.style.width ? { x: parseFloat(thumb.dataset.x) } : null);
    thumbSpots.set(key, to);
    const place = (p) => {
      thumb.style.transform = `translate(${p.x}px, ${to.y}px)`;
      thumb.style.width = `${p.w || to.w}px`;
      thumb.style.height = `${to.h}px`;
      thumb.dataset.x = String(p.x);
    };
    if (!from || from.x === to.x) {
      thumb.classList.add("still");
      place(to);
      void thumb.offsetWidth;
      thumb.classList.remove("still");
      return;
    }
    if (!thumb.style.width) {
      thumb.classList.add("still");
      place(from);
      void thumb.offsetWidth;
      thumb.classList.remove("still");
    }
    thumb.dataset.dir = to.x > from.x ? "right" : "left";
    thumb.classList.remove("moving");
    void thumb.offsetWidth;
    thumb.classList.add("moving");
    place(to);
  }

  // Sprout's mark, growing (Tom picked "draw and unfold", 2026-12-23): the
  // stem draws itself, then each leaf pops open with the shared spring.
  // One inline SVG anywhere: growSprout() returns it; hide.css animates
  // .byt-grow (and the boot cover in home.css uses the same steps).
  function growSprout() {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "byt-grow");
    svg.setAttribute("aria-hidden", "true");
    for (const [cls, d] of [
      ["byt-grow-stem", "M12 21v-8.5"],
      ["byt-grow-leaf byt-grow-r", "M12 12.5C12 8 15 5 20.5 4.5 20.5 9.5 17 12.5 12 12.5z"],
      ["byt-grow-leaf byt-grow-l", "M12 15c0-3.6-2.6-6-7.5-6.2C4.5 12.6 7.2 15 12 15z"],
    ]) {
      const path = document.createElementNS(NS, "path");
      path.setAttribute("class", cls);
      path.setAttribute("d", d);
      svg.append(path);
    }
    return svg;
  }

  const api = { growSprout, sageText, toast, act, renderPending, KIND_LOOK, ICONS, iconOf, iconChip, tone, markOf, SCOUT, SAGE, kindOf, kindName, isStale, band, label, why, tooltip, filteredText, renderBadge, renderStatus, springThumb, lastStatus: null };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT_UI = api;
})(globalThis);
