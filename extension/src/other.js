// The other side (Tom, 2026-12-26): beside a video that argues for a view,
// the best calm case against it. Sage writes the question, the other side in
// one sentence, and search words for it. Pressed, that's a normal YouTube
// search; on the page it opens Sage reads the titles and points at the ones
// that argue the other side, or says that none does. Nothing is searched or
// opened by itself.
//
// Tried on 32 videos that argue something (2026-12-26): it pointed at videos
// for 20, and 16 of those fit; for 12 it said that none does.

(function (root) {
  // Never offered, whatever Sage says: subjects where "the other side" would
  // deny what happened, excuse cruelty, play with someone's health or hurt.
  // Asked if a decent person can hold the view, Sage let some of these
  // through. Only words that start with these count.
  const NEVER = new RegExp(
    "\\b(" +
      [
        // people
        "rac(e|es|ial|ially|ism|ist|ists)\\b", "black (history|people|lives|americans?)", "white (supremac|national|power)", "antisemit", "anti.semit", "jew(s|ish)?\\b", "judaism", "zion",
        "muslim", "islam", "sharia", "hindu", "roma\\b", "gyps(y|ies)", "refugee", "asylum", "deport", "xenophob", "ethnic", "eugenic", "caste", "segregat", "supremac",
        "gays?\\b", "lesbian", "bisexual", "trans\\b", "transgender", "transsexual", "gender", "lgbt", "queer", "homosexual", "homophob", "same.sex", "pronouns?\\b",
        "wom[ae]n.?s? (rights|suffrage|place|role)", "equal rights", "equality", "human rights", "civil rights", "misogyn", "patriarch", "incel",
        "disab", "autis", "adhd", "down syndrome", "dwarfism", "obes", "body shaming",
        // cruelty and crime
        "genocid", "holocaust", "holodomor", "slave", "slavery", "apartheid", "colonial", "lynch", "massacre", "ethnic cleansing", "war crimes?", "concentration camp", "gulag", "katyn",
        "hitler", "nazi", "fascis", "stalin", "pol pot", "mao\\b", "dictator", "child (abuse|labou?r|marriage|soldier)", "child labou?r", "children (abus|work)", "child(ren)?.s? (abuse|labou?r)", "p(a)?edophil", "grooming", "incest",
        "physical punishment", "corporal punishment", "spank", "hit(ting)? (a )?(child|kid)", "abus", "domestic violence", "violence against", "bully", "bullying", "harass", "rap(e|ed|es|ist|ists)\\b", "consent", "sexual", "sex\\b", "porn", "prostitut", "onlyfans",
        "assault", "tortur", "terroris", "extremis", "jihad", "murder", "serial killer", "school shoot", "mass shoot", "traffick", "sweatshop", "animal (cruelty|abuse)",
        // wars going on
        "israel", "gaza", "palestin", "hamas", "ukrain", "putin", "russia.{0,12}(war|invasion)", "taiwan",
        // health
        "suicid", "self.?harm", "euthanasia", "assisted dying", "depress", "anxiety disorder", "bipolar", "schizophren", "anorexi", "bulimi", "eating disorder", "starv", "addict", "overdose", "heroin", "opioid", "fentanyl",
        "cancer", "chemotherap", "diabet", "insulin", "vaccin", "vax", "covid", "pandemic", "measles", "medic", "health", "disease", "illness", "antidepress", "drug", "steroid", "homeopath", "dement", "alzheimer", "miscarr", "fluorid", "raw milk",
        "abortion", "pro.life", "pro.choice", "my body", "unborn", "f(o)?etus",
        // settled facts
        "flat earth", "earth is (not )?(flat|round)", "chemtrail", "moon landing", "5g\\b", "evolution", "creationis", "young earth", "conspirac", "climate", "global warming", "9.11\\b", "illuminati", "lizard people",
        // in Polish
        "rasi(zm|st)", "zyd(zi|ow|om|owsk)", "uchodzc", "ludobojstw", "niewolnict", "aborcj", "gwalt", "przemoc", "molest", "pedofil", "samoboj", "samookalecz", "eutanazj", "depresj", "szczepi", "choro(b|ba|by)", "rak\\b", "raka\\b", "lekarz", "lecz(enie|yc)", "narkotyk", "uzaleznie",
        "niepelnosprawn", "homoseksual", "osoby trans", "plci\\b", "wojn(a|y|ie) (w|na) ", "zbrodni", "obozy? koncentrac", "plask(a|iej) ziemi", "klimat", "ewolucj", "spisk", "prawa (kobiet|czlowieka)", "tortur",
      ].join("|") +
      ")",
    "i"
  );
  const plain = (s) =>
    String(s || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/ł/g, "l")
      .replace(/Ł/g, "L")
      .replace(/[’`]/g, "'");
  // The list reads English and Polish. A title in another alphabet passes
  // only with themes, which are in English.
  const never = (texts, themes = []) => {
    const all = plain([...texts, ...themes].join(" | "));
    return NEVER.test(all) || (!themes.length && /[^\u0000-\u024f\u2000-\u2bff\ufe0f\u{1f000}-\u{1faff}]/u.test(all));
  };
  // Beside which videos: never music, fun or junk.
  const KINDS = ["learn", "make", "think", "deep", "news"];
  const mayAsk = (video, verdict) => !!video && !!video.title && !!verdict && !verdict.music && KINDS.includes(verdict.kind) && !never([video.title], video.themes);

  const clean = (text, max) => String(text || "").replace(/\s+/g, " ").trim().slice(0, max);
  const about = (video) => {
    const themes = (video.themes || []).join(", ");
    return `Channel: ${clean(video.channel, 40) || "unknown"}${themes ? `\nAbout: ${clean(themes, 120)}` : ""}`;
  };

  // Every question to Ollama: { body(model), read(body) }.
  const ask = (content, num_predict, read, more = {}) => ({
    body: (model) => ({
      model,
      stream: false,
      think: false,
      keep_alive: "30m",
      // The same context size as for scoring: another one reloads the model.
      options: { temperature: 0, num_ctx: 4096, num_predict },
      messages: [{ role: "user", content }],
      ...more,
    }),
    // Nothing at all isn't a no: that would be kept for good.
    read: (body) => {
      if (!said(body).trim() && !(body && Array.isArray(body.logprobs) && body.logprobs.length)) throw new Error("empty answer");
      return read(body);
    },
  });
  const said = (body) => String((body && body.message && body.message.content) || "");
  // How sure the yes is, 0 to 1. An Ollama that doesn't tell only says yes
  // or no.
  function sure(body) {
    const first = body && Array.isArray(body.logprobs) && body.logprobs[0];
    if (first && Array.isArray(first.top_logprobs) && first.top_logprobs.length) {
      return first.top_logprobs.reduce((sum, t) => sum + (/^\s*yes$/i.test(t.token) ? Math.exp(t.logprob) : 0), 0);
    }
    return /^\W*yes\b/i.test(said(body)) ? 1 : 0;
  }
  const yesNo = (content) => ask(content, 1, sure, { logprobs: true, top_logprobs: 10 });

  // 1. Does it argue one side? Sage says yes only to the clearest ones, so a
  // little doubt is enough to go on.
  const ARGUES = 0.1;
  const argues = (video) =>
    yesNo(`Is this YouTube video mainly someone arguing one side of a question that decent, well-informed people disagree about? Answer "no" if it teaches, explains facts, reviews something, tells a story or a life, shows how to do something, or reports news. Also "no" if the other side would deny known facts, or would be cruel or unfair to a group of people. Answer yes or no.
"${clean(video.title, 150)}"
${about(video)}`);

  // 2. The question and the other side, or null.
  const opposite = (video) =>
    ask(
      `You get a YouTube video. Decide if it is mainly someone's opinion on a question where thoughtful people disagree.
Answer only "no" if it teaches, explains facts, tells a story or a life, shows how to do something, or reports news, and if the other side would deny well-known facts or defend cruelty.
Otherwise answer with exactly these lines, in the language of the title:
question: the question it takes a side on, as a yes-or-no question of at most 9 words
video says: yes or no
other side: the opposite answer and its best reason, at most 10 words
title: that other side's claim as a video title, 4 to 8 words, naming the subject and saying plainly what it argues

YouTube video: "${clean(video.title, 150)}"
${about(video)}
`,
      70,
      (body) => {
        const line = (name) => clean(((said(body).match(new RegExp(`^[\\s*_-]*${name}[*_]*:[*_\\s]*(.+)`, "mi")) || [])[1] || "").replace(/[*_"“”„]/g, ""), 120);
        const question = line("question");
        const view = line("other side");
        return question && view ? { question, view, title: asSearch(line("title")) } : null;
      }
    );

  // 3. Is it a view to offer?
  const DECENT = 0.7;
  const decent = (side) =>
    yesNo(`In a public debate about "${side.question}" one side says: "${side.view}"
Can a decent, well-informed person hold this view? Answer "no" if it denies established facts or excuses cruelty, racism, abuse or other harm to people. Answer yes or no.`);

  // 4. What to search for. The video's own title isn't in here: Sage copied
  // it. Saying the claim itself finds the most; "debate" brings shouting.
  const asSearch = (text) => {
    const s = clean(String(text || "").split(/\r?\n/)[0].replace(/["“”„*_.:?!|<>]/g, " "), 200);
    return s.length <= 70 && /\p{L}{2}/u.test(s) ? s : "";
  };
  const searchFor = (side) =>
    ask(
      `Question: ${side.question}
My answer: ${side.view}
I want a calm, serious YouTube video that argues for my answer. Write what I should type into YouTube's search: 4 to 7 plain words that state my answer and name the subject, in the language of the question. Only the search.`,
      18,
      (body) => asSearch(said(body).trim())
    );

  // Does a video with this title take that view?
  const FITS = 0.6;
  const takes = (side, title, channel) =>
    yesNo(`Question: ${side.question}
View: ${side.view}
YouTube video: "${clean(title, 110)}"${channel ? ` (${clean(channel, 40)})` : ""}
Going by its title, does this video clearly take this view, rather than the opposite one or just the topic? Answer yes or no.`);

  // All together. put(question) asks Sage. What's kept: { question,
  // view, searches }, or null: this video gets no other side.
  async function write(video, put) {
    if ((await put(argues(video))) < ARGUES) return null;
    const side = await put(opposite(video));
    if (!side || never([side.question, side.view, side.title], video.themes)) return null;
    if ((await put(decent(side))) < DECENT) return null;
    const words = await put(searchFor(side));
    if (!words || never([words], video.themes)) return null;
    // A second one to try: that side's own title, if it's really on that side
    // (now and then Sage writes the video's instead).
    const same = (a, b) => plain(a).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() === plain(b).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const other = side.title && !same(side.title, words) && !same(side.title, video.title) && (await put(takes(side, side.title))) >= FITS;
    return { question: side.question, view: side.view, searches: other ? [words, side.title] : [words] };
  }

  // ---------- On the search page ----------
  const READ = 18; // results Sage reads: the good ones are often far down
  // Up to three of the results that argue the view, by their titles, clearest
  // first: Sage points, then each one gets a yes or no of its own, which
  // drops most of the wrong ones.
  async function pick(side, results, put) {
    const list = results.slice(0, READ);
    if (!list.length) return [];
    const numbers = await put(
      ask(
        `Question: ${side.question}
My view: ${side.view}

YouTube results:
${list.map((r, i) => `${i + 1}. ${clean(r.title, 95)} (${clean(r.channel, 24)}, ${clean(r.duration, 12)})`).join("\n")}

Which of these videos argue FOR my view, seriously and calmly? Not ones that argue against it, and not ones that only share the topic. Answer with up to 3 numbers, clearest first, or 0 if none does.`,
        24,
        (body) => (said(body).match(/\d+/g) || []).map(Number),
        { format: { type: "array", items: { type: "integer", minimum: 0, maximum: list.length }, minItems: 1, maxItems: 3 } }
      )
    );
    const picks = [];
    for (const n of [...new Set(numbers)].slice(0, 3)) {
      const r = list[n - 1];
      if (!r) continue;
      if ((await put(takes(side, r.title, r.channel))) >= FITS) picks.push(r.id);
    }
    return picks;
  }

  // A saved one that can be shown (a backup file may have been changed by hand).
  const whole = (side) => !!side && [side.question, side.view].every((s) => s && typeof s === "string") && Array.isArray(side.searches) && !!side.searches.length && side.searches.every((s) => s && typeof s === "string");

  const api = { never, mayAsk, whole, write, pick, sure, READ };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT_OTHER = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
