// Go deeper (Tom, 2026-12-25): while a video plays, what else is worth
// watching on the same subject. First from your own library, matched here
// without any AI. Then up to three searches, written once per video by the
// AI (background.js, deeperWords), that only run when you press one. For a
// video that's fun or news the searches ask how the thing is made instead.
//
// Tried on a real library (2026-12-25): about 3 in 4 matches were on the
// video's subject; sorting by broad goal and score got 1 in 12.

(function (root) {
  const STOP = new Set(
    `a an and are as at be but by for from how i in into is it its my of on or our so that the their they this to was we what when where
    which who why will with you your not no do does did can could just more most all any every about after before than then there these those
    up out new one two first last best explained video part episode full official ep vs using use used make making made get got has have had
    here if me us go going really actually ever never im dont youre minutes minute hours hour years year day days things thing way ways re view
    się jest jak nie dla czy co na do ze za po od tak ale oraz przez`.split(/\s+/)
  );
  // Themes too wide to say what a video is about: they fit half the library.
  const WIDE = new Set(
    `history,science,space,nature,technology,programming,engineering,maths,health & fitness,psychology,philosophy,self-improvement,business,money,
    politics & society,art & design,filmmaking,music making,writing & books,languages,cooking,crafts & diy,games,sports,travel,entertainment,other,
    reaction,trailer,game trailer,challenge,gameplay,music,review,parody,podcast,time,animation,speedrun,memes,vlog,vlogs,drama,news,interview,debate,
    demo,personal growth,personal development,existentialism,religion,education,design,development,future technology,future of technology,physics,art,
    culture,society,ethics,creativity,storytelling,lifestyle,meaning of life,gaming,video games,video game,software,analysis,documentary,innovation,
    mental health,mindset,motivation,life lessons,spirituality,self improvement,creative process,problem solving,decision making,human nature,horror,
    sci-fi,science fiction,fantasy,comedy,adventure,action,movie,movies,movie review,film review,film analysis,game review,book review,space exploration,
    artificial intelligence,ai,future of ai,character development,europe`
      .split(",")
      .map((t) => t.trim())
  );
  // The same for single words. They still count a little, as a second hint.
  const WIDE_WORDS = new Set(
    `reaction trailer challenge gameplay music parody podcast time animation speedrun meme vlog drama interview sci fi horror movie film review
    comedy adventure exploration artificial intelligence ai model need know development design game gaming technology system analysi history philosophy
    future creation creative process art world build building impact theory experience learning life personal growth social human modern become became
    perfect science self improvement technique method simulation cultural culture society role physic electronic beginner spent character ethic christma
    fantasy debate demo europe apocalypse action origin story guide tutorial documentary episode season
    home house food tech computer language coding survival health people work family christian`.split(/\s+/)
  );

  const plain = (s) =>
    String(s || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[’']s\b/g, "")
      .replace(/[’']/g, "");
  const tokens = (s) => plain(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const stem = (w) => (w.length > 4 ? w.replace(/ies$/, "y").replace(/([^s])s$/, "$1") : w);
  const words = (s) => [...new Set(tokens(s).filter((w) => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w)).map(stem))];
  const themesOf = (it) => (it.verdict && Array.isArray(it.verdict.themes) ? it.verdict.themes : []);
  const goalOf = (it) => (it.verdict && Array.isArray(it.verdict.goals) && it.verdict.goals[0]) || "";

  // What each video is about, as sets of themes and words.
  function facts(it) {
    const themes = themesOf(it).map((t) => plain(t).trim());
    const all = tokens(it.title);
    return { it, themes, inThemes: words(themes.join(" ")), inTitle: words(it.title), pairs: new Set(all.slice(1).map((w, i) => `${all[i]} ${w}`)) };
  }
  // How rare each theme and word is in the library: a rare one says more.
  function indexOf(list) {
    const theme = new Map();
    const word = new Map();
    const names = new Set(); // themes of one word, such as the name of a film: sharing it is enough
    const add = (map, k) => map.set(k, (map.get(k) || 0) + 1);
    for (const f of list) {
      for (const t of new Set(f.themes)) {
        add(theme, t);
        if (!t.includes(" ") && t.length > 3 && !WIDE.has(t) && !WIDE_WORDS.has(stem(t))) names.add(stem(t));
      }
      for (const w of new Set([...f.inThemes, ...f.inTitle])) add(word, w);
    }
    const rare = (map) => (k) => Math.log(1 + list.length / (map.get(k) || 1));
    return { theme: rare(theme), word: rare(word), names };
  }

  // How close b is to a (0: not on the same subject), and what they share.
  function closeness(a, b, index) {
    let s = 0;
    let strong = 0;
    let hints = 0;
    const why = [];
    const done = new Set();
    const shared = new Set([...a.themes.filter((t) => b.themes.includes(t) || b.pairs.has(t)), ...b.themes.filter((t) => a.pairs.has(t))]);
    for (const t of shared) {
      for (const w of words(t)) done.add(w);
      if (WIDE.has(t)) {
        s += 0.5;
        continue;
      }
      const x = Math.max(2.2 * index.theme(t), index.names.has(stem(t)) ? 9 : 0);
      s += x;
      strong++;
      why.push([x, t]);
    }
    for (const w of new Set([...a.inThemes, ...a.inTitle])) {
      if (done.has(w)) continue;
      const mine = a.inThemes.includes(w);
      const its = b.inThemes.includes(w);
      const inTitle = b.inTitle.includes(w);
      if (!its && !inTitle) continue;
      if (WIDE_WORDS.has(w)) {
        s += 0.3;
        continue;
      }
      const name = index.names.has(w);
      const subject = mine && a.inTitle.includes(w) && w.length > 3;
      const x = index.word(w) * (mine ? 1 : 0.7) * (its ? 1 : 0.7) * (subject ? 1.5 : 1);
      s += name ? Math.max(x, 9) : x;
      hints += (subject && inTitle) || name ? 2 : 1;
      why.push([x, w]);
    }
    if (a.it.channel && a.it.channel === b.it.channel) {
      s += 4;
      if (hints >= 2) strong++;
    }
    if (goalOf(a.it) && goalOf(a.it) !== "other" && goalOf(a.it) === goalOf(b.it)) s += 1.5;
    // A long title or many themes share a word by chance more easily.
    s /= Math.sqrt(1 + (b.inTitle.length + b.inThemes.length) / 20);
    return { s: strong || hints >= 2 ? s : 0, why: why.sort((x, y) => y[0] - x[0]).map(([, w]) => w) };
  }

  // "planet" -> "Planets", as this video itself writes it.
  function asWritten(w, ...from) {
    if (w.includes(" ")) return w;
    for (const text of from) for (const m of String(text || "").matchAll(/[\p{L}\p{N}]+/gu)) if (stem(plain(m[0])) === w) return m[0];
    return w;
  }

  const CLOSE_ENOUGH = 7;
  // The videos in `offered` on the same subject as `here`, closest first:
  // [{ it, on: ["procedural generation", "planets"] }]. `known` is the whole
  // library, only to tell rare words from common ones.
  function matches(here, offered, known = offered, limit = 3) {
    if (!here || !here.title) return [];
    const all = known.some((it) => it.id === here.id) ? known : [...known, here];
    const byId = new Map(all.filter((it) => it.title).map((it) => [it.id, facts(it)]));
    const index = indexOf([...byId.values()]);
    const a = byId.get(here.id) || facts(here);
    const out = [];
    for (const it of offered) {
      if (it.id === here.id || !it.title) continue;
      const { s, why } = closeness(a, byId.get(it.id) || facts(it), index);
      if (s < CLOSE_ENOUGH) continue;
      const v = it.verdict || {};
      // Among close ones, those you raised yourself come first.
      out.push({ it, s: s + (v.user === "good" || v.user === "up" ? 4 : 0) + (v.score || 0) * 0.3, on: why.slice(0, 2).map((w) => asWritten(w, it.title, themesOf(it).join(", "))), why });
    }
    out.sort((x, y) => y.s - x.s);
    const top = out.slice(0, limit);
    // One subject they all share (a film, a game) can be the heading.
    const same = top.length ? top[0].why.find((w) => top.every((m) => m.why.includes(w))) : null;
    return top.map(({ it, on }) => ({ it, on, same: same ? asWritten(same, here.title, themesOf(here).join(", ")) : null }));
  }

  // ---------- Searches ----------
  const GROWTH = ["learn", "make", "think"];
  const isLight = (v) => !!v && !GROWTH.includes(v.kind);
  const clean = (text, max) => String(text || "").replace(/\s+/g, " ").trim().slice(0, max);

  // light: the video is fun or news, so the searches look for something more
  // worthwhile on its subject. The third line, the story behind it, brings up
  // fan talk ("lore"), so it's left out of the answer; without asking for it
  // the first two got worse (tried on 12 videos, 2026-12-25).
  function buildRequest(video, model, light) {
    const about = (video.themes || []).join(", ");
    const what = `YouTube video: "${clean(video.title, 150)}"\nChannel: ${clean(video.channel, 40) || "unknown"}${about ? `\nAbout: ${clean(about, 120)}` : ""}\n`;
    const ask = light
      ? `It's light entertainment. I like its subject and want something more worthwhile on it. Write three YouTube searches, 2 to 5 plain words each, in the language of the title, each naming the actual subject:
made: how it is made
craft: the skill, design or science in it
story: the real history or ideas behind it
Answer with exactly those three lines.`
      : `I enjoyed it and want to go deeper into this topic. Write three YouTube searches, 2 to 5 plain words each, in the language of the title, each naming its actual subject:
deeper: the same subject, for someone who already knows the basics
story: the people or the history behind it
next: a related subject to learn after this one
Answer with exactly those three lines.`;
    return {
      model,
      stream: false,
      think: false,
      keep_alive: "30m",
      // The same context size as for scoring: another one reloads the model.
      options: { temperature: 0, num_ctx: 4096, num_predict: 70 },
      messages: [{ role: "user", content: what + ask }],
    };
  }

  // The answer's lines as plain searches: no labels, quotes or bullets (a
  // quoted search makes YouTube look for those exact words).
  function parseSearches(text, title, light) {
    const out = [];
    const lines = String(text || "").split(/\r?\n/).filter((l) => l.trim());
    for (const line of light ? lines.slice(0, 2) : lines) {
      const s = line
        .replace(/^[\s*_>#\-•\d.)]*/, "")
        .replace(/^[*_"]*(deeper|story|next|made|craft)[*_"]*\s*[:=–-]\s*/i, "")
        .replace(/["“”„*_`]/g, "")
        .replace(/[\s.,;:!?]+$/, "")
        .trim();
      const n = s.split(/\s+/).length;
      if (!s || s.length > 60 || n > 8 || /[:<>]/.test(s) || !/\p{L}{2}/u.test(s) || /^how it('s| is| was) made$/i.test(s)) continue;
      if (plain(s) === plain(title) || out.some((o) => plain(o) === plain(s))) continue;
      out.push(s);
    }
    return out.slice(0, 3);
  }

  // Without the AI: two of its own themes. They land in the right field,
  // though not always on the exact subject. For a fun video how it's made.
  function plainSearch(video, light) {
    const themes = (video.themes || []).filter((t) => !WIDE.has(plain(t).trim()));
    if (themes.length) return [light ? `making of ${themes[0]}` : themes.slice(0, 2).join(" ")];
    if (light) return [];
    const title = tokens(video.title).filter((w) => !STOP.has(w)).slice(0, 5).join(" ");
    return title ? [title] : [];
  }

  // { [id]: { searches } }, the shape background.js expects of an answer.
  function parseResponse(videos, body, light) {
    const content = body && body.message && body.message.content;
    const searches = parseSearches(content, videos[0].title, light);
    return searches.length ? { [videos[0].id]: { searches } } : {};
  }

  const api = { matches, buildRequest, parseResponse, parseSearches, plainSearch, isLight };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT_DEEPER = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
