// The AI filter's brain: the prompt we send to the local model, and how we
// read its answer. Shared by the background script and the tests.

(function (root) {
  const DEFAULT_MODEL = "gemma4:e2b-it-qat";
  // The slower, better model that checks videos again when the fast one
  // has nothing to do, best scores first.
  const DEFAULT_REVIEW_MODEL = "gemma4:e4b-it-qat";
  // Bump when the prompt or answer format changes, so old scores are redone.
  // Saved scores live in storage.local under "s<version>:<videoId>".
  const SCORE_VERSION = 6;
  const scoreKey = (id) => `s${SCORE_VERSION}:${id}`;
  // Bumped when the prompt's rules change in a way that should reach saved
  // scores: Sage checks older ones again (only those the change affects).
  // 2: films/games analysis is light, "high" is rare, 10 needs Sage.
  // 3: Tom's categories: learn, make, think, news, fun, music, junk
  //    (deep dive and gaming are gone), and a "top" rating.
  const PROMPT_VERSION = 3;
  // Scores saved before 0.8.1 don't say which model gave them; it was this one.
  const LEGACY_MODEL = "gemma3:4b";
  const OLD_MODEL = "old model";
  const OLLAMA_URL = "http://localhost:11434";

  // A video is hidden when its score is below the threshold for the
  // chosen strictness. Scores run from 0 (pure junk) to 10 (life-changing).
  const STRICTNESS = {
    lenient: { label: "Lenient: only obvious junk", threshold: 3 },
    balanced: { label: "Balanced", threshold: 4 },
    strict: { label: "Strict: only clearly worthwhile videos", threshold: 6 },
  };

  // The model sorts each video into a kind instead of picking a number:
  // small models asked for 0-10 hedged at 6 for almost everything, while a
  // kind is a clearer question. A kind answers "what do I get from this
  // video?" (Tom's categories, 0.28.0). Each kind owns a band of scores,
  // and the model also says how good the video is for its kind (low, mid,
  // high, top), which picks the score in the band. So the strictness
  // levels mean something: Lenient (below 3) hides junk, Balanced (below 4)
  // also hides low-effort fun and news, and Growth only (below 6) keeps
  // just learn, make and think.
  // "light" is the stored key for what's shown as "fun", so saved scores
  // and marks didn't need rewriting.
  const KINDS = {
    junk: { scores: [0, 1, 2, 2], label: "junk", word: "junk" },
    light: { scores: [3, 4, 5, 5], label: "fun", word: "fun" },
    news: { scores: [3, 4, 5, 5], label: "news", word: "news" },
    // 9 and 10 are earned on top (growthScore), not given by the band.
    learn: { scores: [6, 7, 8, 8], label: "learn", word: "learn" },
    make: { scores: [6, 7, 8, 8], label: "make", word: "make" },
    think: { scores: [6, 7, 8, 8], label: "think", word: "think" },
    music: { scores: [5, 5, 5, 5], label: "music", word: "music" },
  };
  for (const k of Object.values(KINDS)) k.score = k.scores[1];
  const QUALITIES = ["low", "mid", "high", "top"];
  const KIND_NAMES = Object.keys(KINDS);
  // The kinds that count as growth: what "Growth only" keeps.
  const GROWTH = ["learn", "make", "think"];
  // What the model may answer: "learn:high", "fun:mid", ..., and "music".
  const ANSWERS = [
    ...KIND_NAMES.filter((k) => k !== "music").flatMap((k) => QUALITIES.map((q) => `${KINDS[k].word}:${q}`)),
    "music",
  ];
  // Before 0.28.0: "deep" (deep dive) and "gaming" were kinds too. Saved
  // verdicts keep them; modern() renames them when they're read.
  const THINK_GOALS = new Set(["philosophy", "psychology", "self-improvement", "politics & society"]);

  // Broad goals: every video is put in one, so a few goals cover most of
  // what you watch. The specific themes of a full check ("roman history")
  // sit under them ("history").
  const GOALS = [
    "history", "science", "space", "nature", "technology", "programming", "engineering", "maths",
    "health & fitness", "psychology", "philosophy", "self-improvement", "business", "money",
    "politics & society", "art & design", "filmmaking", "music making", "writing & books", "languages",
    "cooking", "crafts & DIY", "games", "sports", "travel", "entertainment", "other",
  ];
  const goalKey = (i) => `g${i}`;
  // Matched without case: the model may write "crafts & diy".
  const GOAL_BY_LOWER = Object.fromEntries(GOALS.map((g) => [g.toLowerCase(), g]));

  // Kept short: on a laptop every prompt token costs time on each request.
  const SYSTEM_PROMPT = `You sort YouTube videos for someone who wants to grow, not to be hooked. For each video pick ONE kind, by what the viewer gets from it:
junk: rage-bait, outrage/"DESTROYED"/"DISMANTLES" debates, drama, gossip, clickbait, pranks, memes, compilations, reaction videos, shouting titles; conspiracy and fear hooks ("They hid...", "nobody is telling you"); streamer and YouTuber drama; pseudo-science (manifestation, frequency healing, astrology); meme and slang origins; vague AI hype ("EVERYTHING changes now").
fun: anything made to entertain: comedy, vlogs, let's plays, trailers, challenges, sports highlights; and everyday talk about films, TV, games and books: reviews, ratings, rankings, recaps, endings explained, easter eggs, theories, lore.
news: only matters now and is old in a few months: current events, politics of the day, launches, new products and AI models, predictions, "what's new", commentary on any of these.
learn: explains how something works: science, history, maths, technology, economics, nature, how something came to be; and the arts: what a painting, building, piece of music, book, film or game does and why it works (technique, design, craft, meaning, the artist's life).
make: shows something being made or done: tutorials, how-to, building, coding, devlogs, crafts, cooking, design, film-making and behind the scenes.
think: ideas and how to live: philosophy, psychology, faith, society, self-improvement; lectures, interviews and long conversations with a thoughtful person.
music: songs, albums, DJ mixes, jazz/lo-fi/ambient/study playlists, concerts. (A lesson, analysis or documentary ABOUT music is learn.)
Judge the substance, not the volume: a loud word ("INSANE", "MASSIVE") on a real topic isn't junk; junk is when the hook IS the content. Use the length: a clip under 2 minutes rarely teaches much. A description, when given, says more than the title.
Examples: "Pro-Choice Student DESTROYED by Logic!" junk:low. "I Played 100% of Some Game" fun:mid. "Dune Part Three review" fun:mid. "Every Easter Egg in Some Movie" fun:mid. "The Genius of Vermeer's Light" learn:mid. "How Kurosawa Moves the Camera" learn:mid. "Why This Level Design Works" learn:mid. "New AI model tested" news:mid. "How Index Funds Work" learn:mid. "The Fall of Rome, Explained" learn:mid. "Building a Cabin by Hand" make:mid. "Game devlog #4" make:mid. "What Makes a Good Life? A Conversation" think:mid.
Then say how good it is for its kind: low (lazy, padded, clickbait-y), mid (ordinary, and most videos are mid), high (rare: excellent work from someone who really knows the subject; when unsure, it is mid; a famous subject, a known name or a clever title isn't enough), top (one in fifty: the video you would tell a friend to drop everything for; almost never). Music gets no rating.
Also give each video's broad goal area, the one that fits best from: ${GOALS.join(", ")}.`;

  // How to answer. Plain lines are the fast way: every token the model
  // writes costs time on a laptop, and one short line per video is about a
  // third of the tokens of the JSON answer (keys, quotes, indentation). JSON
  // stays as the fallback for a model that can't keep to the lines.
  const ANSWER_LINES = `
Answer with one line per video and nothing else: its key, kind:rating, goal. Like this:
v0 fun:mid games
v1 learn:high history
v2 music entertainment`;
  const ANSWER_JSON = `
Reply with JSON only, like {"v0": "fun:mid", "g0": "games", "v1": "learn:high", "g1": "history", "v2": "music", "g2": "entertainment"}.`;

  // Scores are keyed by video id ("v0", "v1", ...) so a skipped or extra
  // item can't shift every score onto the wrong video.
  const key = (i) => `v${i}`;

  // A schema keeps the answer compact ({"v0":"learn",...}, a few tokens per
  // video) and limits it to the known kinds. Without it the model wrapped
  // its answer in markdown, writing three times as many tokens.
  function responseSchema(n, opts = {}) {
    const properties = {};
    for (let i = 0; i < n; i++) {
      properties[key(i)] = { type: "string", enum: ANSWERS };
      properties[goalKey(i)] = { type: "string", enum: GOALS };
    }
    // A full check also names the video's themes, which become the
    // suggested goals on the home page.
    if (opts.themes) properties.themes = { type: "array", items: { type: "string" }, maxItems: 3 };
    return { type: "object", properties, required: Object.keys(properties) };
  }

  function correctionsText(corrections) {
    if (!corrections || !corrections.length) return "";
    const lines = corrections.map(
      (c) =>
        `"${clean(c.title, 100)}" (${clean(c.channel, 40) || "?"}): ${
          c.kind && KINDS[modernKind(c.kind, c.goals)] ? KINDS[modernKind(c.kind, c.goals)].word : c.vote === "good" ? "worth keeping" : "junk"
        }`
    );
    return `\nThis viewer's own verdicts on similar videos (follow their taste):\n${lines.join("\n")}`;
  }

  function clean(text, max) {
    return String(text || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max);
  }

  // videos: [{ id, title, channel }]
  // corrections: [{ title, channel, vote: "good" | "junk" }], the viewer's
  // own thumbs up/down, shown to the model as examples of their taste.
  // A full check: one video with its page, transcript and thumbnail.
  const DEEP_NOTE = `
This is a full check of one video. Besides the card you get what its page says (description, tags, YouTube category), the start of its transcript when there is one, and its thumbnail image. The transcript shows what the video really is, so trust it over the title. A thumbnail with a shocked face, red arrows or huge text is a clickbait sign, but a calm topic in a loud thumbnail is still judged by the topic.
Also give its themes: 1 to 3 short lowercase topics the video teaches or is about, general enough to be shared by other videos, such as "roman history", "guitar", "strength training", "personal finance". Not the channel, not the format.`;
  const THEMES_LINES = `
Then one more line: themes: topic, topic`;
  const THEMES_JSON = ` Put them in "themes", a list.`;

  function buildRequest(videos, model, corrections, opts = {}) {
    const lines = videos.map((v, i) => {
      const facts = [
        v.category && `YouTube category: ${v.category}`,
        v.duration && `length ${v.duration}`,
        clean(v.meta, 80),
        v.tags && v.tags.length && `tags: ${clean(v.tags.slice(0, 8).join(", "), 120)}`,
      ]
        .filter(Boolean)
        .join(", ");
      const about = clean(v.description, v.category ? 400 : 160);
      return (
        `${key(i)}: "${clean(v.title, 150)}" (${clean(v.channel, 40) || "unknown channel"})` +
        (facts ? ` [${facts}]` : "") +
        (about ? ` - ${about}` : "") +
        (v.transcript ? `\n  Transcript start: ${clean(v.transcript, 1200)}` : "")
      );
    });
    const json = !!opts.json;
    const answer = json ? ANSWER_JSON + (opts.deep ? THEMES_JSON : "") : ANSWER_LINES + (opts.deep ? THEMES_LINES : "");
    return {
      model: model || DEFAULT_MODEL,
      stream: false,
      think: false,
      ...(json ? { format: responseSchema(videos.length, { themes: !!opts.deep }) } : {}),
      keep_alive: opts.keepAlive || "30m",
      // Cap the answer length: some models never stop when forced into JSON.
      // A short context keeps the model's memory small: the default
      // context of bigger models filled a 16 GB Mac and froze it.
      options: {
        temperature: 0,
        num_ctx: 4096,
        num_predict: json ? Math.max(200, 24 * videos.length + 60) : Math.max(100, 14 * videos.length + 40),
      },
      messages: [
        { role: "system", content: SYSTEM_PROMPT + (opts.deep ? DEEP_NOTE : "") + answer + correctionsText(corrections) },
        {
          role: "user",
          content: lines.join("\n"),
          ...(opts.images && opts.images.length ? { images: opts.images } : {}),
        },
      ],
    };
  }

  // Returns { [videoId]: { score } } for the videos the model rated.
  // Reads "v3": 7 style pairs wherever they appear, so stray text, code
  // fences or a missing brace don't lose the answer.
  function parseResponse(videos, body) {
    const content = body && body.message && body.message.content;
    if (typeof content !== "string") return {};
    const out = {};
    const goals = {};
    // JSON: "v3": "learn:mid" and "g3": "history" pairs, wherever they are.
    const pairs = content.matchAll(/"v(\d+)"\s*:\s*"?([a-z]+(?::[a-z]+)?|-?\d+(?:\.\d+)?)/gi);
    for (const [, index, value] of pairs) take(Number(index), value);
    for (const [, index, goal] of content.matchAll(/"g(\d+)"\s*:\s*"([^"]+)"/g)) goals[index] = goal;
    // Lines: "v3 learn:mid history", also with stray markdown, a colon
    // after the key or the goal in brackets.
    for (const line of content.split(/\r?\n/)) {
      const m = line.match(/^[\s*_>#-]*v(\d+)[*_"']*\s*[:=)-]?\s*["'*_]*([a-z]+(?:\s*:\s*[a-z]+)?|-?\d+(?:\.\d+)?)\b(.*)$/i);
      if (!m) continue;
      if (take(Number(m[1]), m[2].replace(/\s+/g, "")) && !(m[1] in goals)) goals[m[1]] = m[3];
    }
    for (const [index, goal] of Object.entries(goals)) {
      const video = videos[Number(index)];
      const g = goalFrom(goal);
      if (video && out[video.id] && g) out[video.id].goals = [g];
    }
    const themes = parseThemes(content);
    if (themes.length && videos.length === 1 && out[videos[0].id] && !out[videos[0].id].music) out[videos[0].id].themes = themes;
    return out;

    function take(index, value) {
      const video = videos[index];
      if (!video || out[video.id]) return false;
      const verdict = verdictFor(value);
      if (verdict) out[video.id] = verdict;
      return !!verdict;
    }
  }

  // "history", "(History)", "goal: crafts & DIY." -> a known goal, or null.
  function goalFrom(text) {
    const t = String(text || "")
      .toLowerCase()
      .replace(/^[\s,;:|"'*_(\[-]*(goal( area)?\s*[:=-]\s*)?/, "")
      .replace(/[\s,;.|"'*_)\]]*$/, "")
      .trim();
    return GOAL_BY_LOWER[t] || null;
  }

  // Themes: lowercase, trimmed, at most 3, each under 40 characters.
  function normalTheme(t) {
    return String(t || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}&+' -]/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 40);
  }
  function parseThemes(content) {
    const text = String(content || "");
    const m = text.match(/"themes"\s*:\s*\[([^\]]*)\]/);
    // Or a plain line: "themes: roman history, guitar".
    const line = !m && text.match(/^[\s*_>#-]*themes?[*_]*\s*:\s*(.+)$/im);
    if (!m && !line) return [];
    const raw = m ? [...m[1].matchAll(/"([^"]*)"/g)].map(([, t]) => t) : line[1].split(/[,;]/);
    const found = raw.map((t) => normalTheme(t)).filter((t) => t.length >= 3);
    return [...new Set(found)].slice(0, 3);
  }

  // Music isn't rated (it's fine as background, never "growth"): it gets a
  // 🎵 badge and is never filtered.
  const MUSIC = { score: 5, music: true, kind: "music" };
  // Names a model may write instead of the kind (plain lines aren't held
  // to the list the way JSON is).
  const KIND_ALIASES = {
    fun: "light", entertainment: "light", gaming: "light", game: "light", games: "light",
    learning: "learn", deep: "learn",
    making: "make", "how-to": "make", howto: "make",
    thinking: "think", ideas: "think",
    songs: "music", song: "music",
  };
  // A kind ("learn") or, from older answers, a number.
  function verdictFor(value) {
    const [said, quality = "mid"] = String(value).toLowerCase().split(":");
    const kind = KIND_ALIASES[said] || said;
    if (Object.prototype.hasOwnProperty.call(KINDS, kind)) {
      if (kind === "music") return { ...MUSIC };
      const found = QUALITIES.indexOf(quality);
      const q = found === -1 ? 1 : found;
      return { score: KINDS[kind].scores[q], kind, quality: QUALITIES[q] };
    }
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    if (n < 0) return { ...MUSIC };
    return { score: Math.max(0, Math.min(10, Math.round(n))) };
  }

  // Reads one JSON value that follows "key": in a page, by matching
  // brackets and quotes, so it works on the huge ytInitialPlayerResponse
  // without parsing the whole page (and keeps working when unrelated parts
  // of it change).
  function jsonAfter(html, key) {
    const at = html.indexOf(`"${key}":`);
    if (at < 0) return undefined;
    let i = at + key.length + 3;
    const first = html[i];
    if (first === '"') {
      let j = i + 1;
      while (j < html.length && html[j] !== '"') j += html[j] === "\\" ? 2 : 1;
      try {
        return JSON.parse(html.slice(i, j + 1));
      } catch (e) {
        return undefined;
      }
    }
    if (first !== "[" && first !== "{") return undefined;
    let depth = 0;
    let inString = false;
    for (let j = i; j < html.length && j < i + 200000; j++) {
      const c = html[j];
      if (inString) {
        if (c === "\\") j++;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === "[" || c === "{") depth++;
      else if (c === "]" || c === "}") {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(html.slice(i, j + 1));
          } catch (e) {
            return undefined;
          }
        }
      }
    }
    return undefined;
  }

  // What a video's own page says about it: full description, uploader's
  // tags, YouTube's category, and where its captions are (manual captions
  // in English first, then any language, then auto-generated).
  function parseWatchPage(html) {
    const captionUrl = pickCaptionUrl(jsonAfter(html, "captionTracks"));
    const tags = jsonAfter(html, "keywords");
    const description = jsonAfter(html, "shortDescription");
    const category = jsonAfter(html, "category");
    return {
      description: typeof description === "string" ? description : "",
      category: typeof category === "string" ? category : "",
      tags: Array.isArray(tags) ? tags.filter((t) => typeof t === "string") : [],
      captionUrl,
    };
  }

  // Best caption track: manual English, then manual any language, then
  // auto-generated English, then anything.
  function pickCaptionUrl(tracks) {
    if (!Array.isArray(tracks) || !tracks.length) return "";
    const rank = (t) => (t.kind === "asr" ? 2 : 0) + (/^en/.test(t.languageCode || "") ? 0 : 1);
    const best = tracks.filter((t) => t && t.baseUrl).sort((a, b) => rank(a) - rank(b))[0];
    return best ? best.baseUrl : "";
  }

  // Caption text from YouTube's json3 caption format.
  function parseTranscript(json) {
    const events = (json && json.events) || [];
    return events
      .flatMap((e) => (e.segs || []).map((s) => s.utf8 || ""))
      .join("")
      .replace(/\s+/g, " ")
      .trim();
  }

  // A saved score as it counts for the model in use now: one that another
  // model gave becomes provisional ("quick"), so it still shows at once but
  // gets scored again. Your votes and rule answers don't depend on a model.
  // Scores from before kinds (0.9.0) count the same way: shown at once,
  // then sorted again.
  // Your own marks: liked ("good" from 👍, "up" from +) or not ("junk",
  // "down", "hide").
  const userLiked = (v) => !!v && (v.user === "good" || v.user === "up");
  const userDisliked = (v) => !!v && (v.user === "junk" || v.user === "down" || v.user === "hide");

  // ---- Kinds before 0.28.0, renamed on read (storage is never rewritten,
  // so an older zip can still read it and old backups restore as they are).
  // gaming -> fun (goal "games" if it had none); deep -> think when its goal
  // is about ideas and how to live, else learn.
  function modernKind(kind, goals) {
    if (kind === "gaming") return "light";
    if (kind === "deep") return THINK_GOALS.has(Array.isArray(goals) ? goals[0] : null) ? "think" : "learn";
    return kind;
  }
  function modern(v) {
    if (!v || (v.kind !== "deep" && v.kind !== "gaming")) return v;
    const out = { ...v, kind: modernKind(v.kind, v.goals), was: v.kind };
    if (v.kind === "gaming" && !(Array.isArray(v.goals) && v.goals.length)) out.goals = ["games"];
    return out;
  }

  // Fiction isn't growth, however smart the analysis (Tom: game and movie
  // analysis kept landing at 9-10, and the models don't hold to the rule).
  // A learn or think video whose own themes or goal say films, games or
  // fiction counts as fun. Never "make": film-making and game development
  // are real making. Real science, history and making-of don't match:
  // "filmmaking" or "physics" aren't fiction words.
  const FICTION = /\b(science fiction|sci-?fi|fantasy|fiction|cosmic horror|horror|films?|movies?|cinema|tv( series| shows?)?|television|anime|manga|comics?|video ?games?|gaming|lore|fandoms?|novels?)\b/i;
  function aboutFiction(v, kinds) {
    if (!kinds.includes(v.kind)) return false;
    const goal = Array.isArray(v.goals) ? v.goals[0] : null;
    if (goal === "games" || goal === "entertainment") return true;
    return (Array.isArray(v.themes) ? v.themes : []).some((t) => FICTION.test(String(t)));
  }
  const asFun = (v) => {
    const q = QUALITIES.includes(v.quality) ? v.quality : "mid";
    return { ...v, kind: "light", quality: q, score: KINDS.light.scores[QUALITIES.indexOf(q)], fiction: true };
  };

  // Since the version after 0.36.4 (Tom, 2026-12-24: well-made essays about
  // art, films, games and books are worth more than fun): only plain talk
  // about fiction is fun, a review, a ranking, lore. What it does and why it
  // works is learn or think. That takes the title, so it's settled once, when
  // a verdict is made (judged), and marked with "art". Verdicts without the
  // mark keep the rule above.
  const ART_RULES = 1;
  const ABOUT_FICTION = /\b(science fiction|sci-?fi|fantasy|fiction|cosmic horror|horror|films?|movies?|cinema|tv( series| shows?)?|television|anime|manga|comics?|video ?games?|gaming|games?|lore|fandoms?|novels?|books?)\b/i;
  const PLAIN_TALK = /\b(reviews?|recaps?|rankings?|ranked|lore|theories|easter eggs?|explained in detail|(ending|story|plot) explained|breakdown|trailers?|spoilers?|fandoms?|marvel|warhammer|timeline|predictions?|(top|best|worst)( \d+)? (\w+ )?(games|films|movies|books|shows))\b/i;
  // Talk about a game's latest changes is plain talk too, and Sage isn't
  // asked about it. How balance works in general doesn't use these words.
  const PATCH_TALK = /\b(buffs?|buffed|nerfs?|nerfed|tier lists?|patch notes|balance patch|theorycraft\w*)\b/i;
  // Never an essay, whatever the AIs say: the fan theory shows, and lists,
  // slideshows and quizzes of famous paintings. "Game Theory:" can also be
  // the maths, so there the goal has to be games or entertainment, or none.
  const ART_LIST = /^(?!.*\b(why|how|meaning|explained)\b).*(\b(top|best|greatest|iconic|famous|expensive)( [\w'’]+){0,3} (paintings|artworks|painters|masterpieces)\b|\bpaintings?\b.*\b(slideshow|wallpaper|screensaver|quiz)\b)/i;
  function notEssay(title, goal) {
    const t = title || "";
    return /\bfilm theory:/i.test(t) || (/\bgame theory:/i.test(t) && (!goal || goal === "games" || goal === "entertainment")) || ART_LIST.test(t);
  }
  const SAYS_ESSAY = /\b(video|movie|film|visual|photo|game|anime)[- ]essays?\b/i;
  function plainTalk(v, title) {
    if (v.kind !== "learn" && v.kind !== "think") return false;
    const goal = Array.isArray(v.goals) ? v.goals[0] : null;
    if (notEssay(title, goal)) return true;
    const words = `${(Array.isArray(v.themes) ? v.themes : []).join(", ")} | ${title || ""}`;
    return (goal === "games" || goal === "entertainment" || ABOUT_FICTION.test(words)) && (PLAIN_TALK.test(words) || PATCH_TALK.test(words));
  }
  // Scout calls most making-of videos fun, because the title names a film or a
  // game, while the prompt says that's make. So a title that clearly says it
  // shows how the thing was made counts as make. Never the ones about
  // reactions, reviews, moments, gossip or a story's own world ("How a Dragon
  // Is Created"). "Behind the scenes" alone isn't enough: that moved 55 promos,
  // music videos, weddings and vlogs of 84 fun videos, so it needs a word for
  // the craft next to it.
  const MAKING_OF = /\b(making[- ]of\b(?! (my|our|his|her) )|behind[- ]the[- ]scenes\b.*\b(practical|visual|special|effects|vfx|stunts?|sets|designing|documentary|filming (on|the|a))|(practical|visual|special|effects|vfx|stunts?|sets|designing|documentary|filming (on|the|a))\b.*\bbehind[- ]the[- ]scenes|look(s|ed)? like behind[- ]the[- ]scenes|directing\b.*\bbehind[- ]the[- ]scenes|breaks? down ([\w'’]+ ){1,6}(scene|shot|sequence)|(?<!your )cinematographer|how .{2,60}\b(was|were) (made(?! (to|fun|up|into|king|queen|famous|rich)\b)|filmed|animated|designed|developed|shot (on(?! (duty|sight|camera|tape|live|his|her|their|the (street|job))\b)|with|using|entirely|for real|in (one|a single|imax|space|secret)))\b|how .{2,60}\b(filmed|shot|animated)\b.{0,60}\b(scenes?|sequence|using|with|look like|in (one|a single|imax))\b|how .{2,60}\b(built|rebuilt|designed|created|composed)\b.{0,60}\b(for|sets?|scenes?|scores?|soundtracks?|costumes?|worlds?|effects|vfx|sounds? of)\b)/i;
  const NOT_MAKING = /\b(scams?|chaos|exposed|crying|kardashians?|dance practice|vlogs?|weddings?|photo ?shoots?|mv|music video|concert|album|commercial|advert|ad|drama|secrets|facts|can't|can’t|cannot|featurettes?|sneak peek|official .*clip|day in (my|the) life|week in my life|react(s|ions?|ing)?|reviews?|ranked|ranking|trailer|teaser|bloopers?|funny|moments|deleted|gossip|easter eggs?|ending|spoilers?|theory|theories|recap|parody|tier list|prank|challenge|lore|would(n't|'ve)?|race|races|murderer|sh[*i]t ?show|(lawyer|doctor|surgeon|seal|expert|therapist|psychologist|cop|detective|agent|veteran|soldier|historian|scientist|pilot|coach)s? breaks? down|making of (an? )?(serial |mass )?(killer|murderer|monster|champion|legend|dictator|terrorist|billionaire|superstar|star|icon|king|nation)|shot (dead|himself|herself|down))\b/i;
  const makingOf = (title) => MAKING_OF.test(title || "") && !NOT_MAKING.test(title || "");
  const artSettled = (v) => (v.art || 0) >= ART_RULES;
  // Every new verdict goes through here once, with the video's title. sure:
  // Sage was asked about just this, so the words for plain talk don't count.
  function judged(v, title, sure = false) {
    if (!v || v.user || v.music) return capScore(v);
    v = { ...modern(v), art: ART_RULES };
    if (v.kind === "light" && makingOf(title)) v = { ...v, kind: "make", score: KINDS.make.scores[Math.max(0, QUALITIES.indexOf(v.quality || "mid"))] };
    return capScore(!sure && plainTalk(v, title) ? asFun(v) : v);
  }

  // Scout still calls some real essays fun, so Sage looks once at the ones
  // that may be (essayLook in background.js; art: 2 says it has). Either Scout
  // did say learn or think and only the words for plain talk made it fun, or
  // there's a word for the work and one for the craft, and none for plain
  // talk. The words were picked on 270 videos Scout had left at fun: 29 of 55
  // essays are asked about, 6 of 85 plain ones and 11 of 110 others.
  const ART_SAGE = 2;
  const A_WORK = /\b(fiction|horror|films?|movies?|cinema\w*|documentar\w*|animation|anime|manga|comics?|video ?games?|gaming|games?|novels?|books?|literature|paint\w*|art|artists?|storytelling|screenwriting)\b/i;
  const ITS_CRAFT = /\b(why|how|what|art|paint\w*|literature|design|masterpiece|meaning|secrets?|craft|essay|analysis|analyzing|cinematic|cinematography|storytelling|directing|directors?|filmmak\w*|editing|philosophy|psychology|aesthetics?|beauty|soul|symbolism|narrative|visual|perspective|style|themes?)\b/i;
  function maybeEssay(v, title, channel) {
    if (notEssay(title, Array.isArray(v.goals) ? v.goals[0] : null)) return false;
    if (SAYS_ESSAY.test(title || "")) return true;
    if (PATCH_TALK.test(title || "")) return false;
    if (v.fiction) return true;
    const words = `${title || ""} | ${(Array.isArray(v.themes) ? v.themes : []).join(", ")}`;
    const all = `${words} | ${channel || ""}`;
    return A_WORK.test(all) && ITS_CRAFT.test(all) && !PLAIN_TALK.test(words);
  }

  // Lessons and talk about music. YouTube files them under Music too, so its
  // category can't tell them from songs; the title nearly always can. Of 136
  // lessons it knows 118, and none of 152 songs (2026-12-25). It never makes
  // anything a lesson by itself: an AI has to have said learn, make or think.
  const LESSON = /\b(lessons?|tutorials?|masterclass|courses?|(music|guitar|chord|jazz|harmony) theory|basics|beginners?|explain(s|ed)?|analy[sz](e|es|ing|is)|breakdown|how (to|i|do|does|did|it|they|we|you|\w+ (works?|became|changed|made))|why (this|is|are|do|does|did|you|we|it|\w+ (is|are|sounds?|works?))|what makes|(history|story|science|anatomy|genesis|birth) of|documentary|learn(ing)?|tips|chords|scales|circle of (5ths|fifths)|understanding|songwriting|composition|devlog|reacts?|reaction|interview)\b/i;
  const lesson = (title) => LESSON.test(title || "");
  // Titles that can hardly be a song's, for where nothing else would put a
  // wrong call right: "What Makes You Beautiful" and "Learning to Fly" pass
  // LESSON, not this. Of 136 lessons it knows 93, and none of the songs among
  // 538 videos, most of them picked for names like a lesson's (2026-12-25).
  const SURE_LESSON = /\b((easy|beginner|first|free) (piano|guitar|keyboard|bass|drum) (lessons?|tutorials?|course)|(piano|guitar|bass|drum|violin|cello|ukulele|keyboard|duduk|music|vocal|singing|theory|production)( \w+)? (lessons?|tutorials?|(crash )?course|master ?class|basics)\b(?!\s*(-|$))|(music|guitar|harmony|jazz) theory\b(?! song)|(chords?|piano|guitar|keyboard|theory|production|songs) for (absolute |complete |total )?beginners|chord progressions?|(guitar|piano|beginner) chords|(major|minor|pentatonic) scales?|scales (&|and) modes|circle of (5ths|fifths)|(was|were) explained to me|(theory|harmony|modes|scales|chords|intervals|rhythms?) explained|(song|music|harmonic|chord|songwriting) analysis|analy[sz]e (music|lyrics|songs?|a song)|what makes this song|why this song (\w+ )?works|song breakdown|how to (play|read|learn) .*\b(piano|guitar|keyboard|sheet)|how to (compose|write (better|great|a (great|good) melody))|(learn|learning) (music|piano|guitar|chords|any song)|songwriting (formula|tips|lessons?|for|analysis)|for songwriters|(history|evolution|origins?) of (jazz|blues|rock|hip.?hop|techno)|(music|jazz|historical) documentary|sound like (franz liszt|liszt|beethoven|bach|mozart|chopin|debussy|rachmaninoff))/i;
  // Bare names ("Circle of Fifths", "Chord Progression"), albums, mixes and
  // remixes can still be music.
  const surelyLesson = (title) =>
    SURE_LESSON.test(title || "") &&
    (title.trim().split(/\s+/).length > 3 || /\b(lessons?|tutorials?|course|basics|explained)\b/i.test(title)) &&
    !/\b(mix|remix|album|mixtape|soundtrack|original score|feat|ft)\b/i.test(title);
  // A saved lesson that the page's category turned into music, as it should
  // be now: what Scout itself had called it, or music to ask Scout about once
  // more (its rules count as old). null: nothing to change.
  function lessonBack(v, title) {
    if (!v || !v.music || v.user || v.category !== "Music" || !lesson(title)) return null;
    const { category, ...rest } = v;
    if (GROWTH.includes(modernKind(v.fast, v.goals))) {
      const { goals, themes, t } = v;
      return judged({ kind: v.fast, score: v.fastScore, quality: v.fastQuality || "mid", model: v.fastModel, pv: v.fastPv || 1, deep: true, ...(goals ? { goals } : {}), ...(themes ? { themes } : {}), t }, title);
    }
    delete rest.refined;
    return { ...rest, pv: Math.min(v.pv || 1, PROMPT_VERSION - 1) };
  }

  // Learn, make and think: low 6, mid 7, high 8. 9 and 10 need both AIs
  // (Scout and Sage, each on its own). Kept in one function so the rule
  // can be tuned on its own.
  const atLeast = (q, min) => QUALITIES.indexOf(q) >= QUALITIES.indexOf(min);
  function growthScore(v) {
    const q = QUALITIES.includes(v.quality) ? v.quality : "mid";
    const band = KINDS[v.kind].scores[QUALITIES.indexOf(q)];
    if (!v.refined || (v.pv || 1) < PROMPT_VERSION) return band; // Scout alone: 8 at most
    if (v.full === "junk" || v.full === "music") return band; // Sage said junk or music and only wasn't believed: no agreement
    // Both must agree it's a growth video (learn, make or think), and rate it.
    if (!GROWTH.includes(modernKind(v.fast, v.goals))) return band;
    if ((v.fastPv || 1) < PROMPT_VERSION) return band; // Scout's vote from older rules: asked again (scoutVote)
    const scout = v.fastQuality;
    if (q === "top" && scout === "top") return 10;
    if (atLeast(q, "high") && atLeast(scout, "high")) return 9;
    return band;
  }

  // Scores from before prompt version 3 keep what they showed before the
  // categories changed (no jump on update day) until they're checked again:
  // the deep band was 7/8/9, and a 10 needed Sage (prompt 2) and Scout to
  // both say deep:high.
  function legacyScore(v) {
    if (!v || v.user || v.music) return v;
    if (v.kind === "deep" && aboutFiction(v, ["deep"])) return asFun(v);
    if (v.kind !== "deep" || !["low", "mid", "high"].includes(v.quality)) return v.score > 9 ? { ...v, score: 9 } : v;
    const scoutHigh = v.fastQuality ? v.fast === "deep" && v.fastQuality === "high" : v.fast === "deep" && v.fastScore >= 10;
    const top = v.quality === "high" && !!v.refined && (v.pv || 1) >= 2 && scoutHigh;
    const score = top ? 10 : [7, 8, 9][["low", "mid", "high"].indexOf(v.quality)];
    return score === v.score ? v : { ...v, score };
  }

  // A closer look at only the card and the thumbnail may not turn a video
  // into junk: small models did that to good videos (22 of 268 on a new
  // account, 2026-12-23). For junk it has to have read the video's page.
  // Until then the first look's kind and rating stand.
  const junkUnread = (v) => !!v && v.kind === "junk" && !!v.deep && v.page === false && !v.user && !v.rule;
  function keepFirst(v, first) {
    if (first.kind === "music") return { ...v, ...MUSIC, quality: undefined };
    const quality = QUALITIES.includes(first.quality) ? first.quality : "mid";
    return { ...v, kind: first.kind, quality, score: KINDS[first.kind].scores[QUALITIES.indexOf(quality)] };
  }
  // The same for ones saved before 0.34.4, when they're read.
  function unjunk(v) {
    if (!junkUnread(v)) return v;
    const kind = modernKind(v.fast, v.goals);
    return kind !== "junk" && Object.hasOwn(KINDS, kind) ? keepFirst({ ...v, full: "junk" }, { kind, quality: v.fastQuality }) : v;
  }

  // Every saved or new verdict goes through here before it's shown or
  // used: old kinds renamed, old scores kept, new ones scored by the rules
  // above. Your own marks only get the rename; their score is yours.
  function capScore(v) {
    if (!v) return v;
    v = unjunk(v);
    if (v.user || v.music) return modern(v);
    if ((v.pv || 1) < PROMPT_VERSION) return modern(legacyScore(v));
    v = modern(v);
    if (!artSettled(v) && aboutFiction(v, ["learn", "think"])) return asFun(v);
    if (GROWTH.includes(v.kind)) {
      const score = growthScore(v);
      return score === v.score ? v : { ...v, score };
    }
    if (KINDS[v.kind] && QUALITIES.includes(v.quality)) {
      const score = KINDS[v.kind].scores[QUALITIES.indexOf(v.quality)];
      return score === v.score ? v : { ...v, score };
    }
    return v.score > 8 ? { ...v, score: 8 } : v;
  }

  function forModel(verdict, model) {
    if (!verdict || verdict.user || verdict.rule) return verdict;
    verdict = capScore(verdict);
    if (verdict.quick && verdict.quick !== OLD_MODEL) return verdict;
    const { quick, ...rest } = verdict;
    // Checked again by the bigger review model: better than any fast score.
    if (rest.refined) return rest;
    const sameModel = (rest.model || LEGACY_MODEL) === (model || DEFAULT_MODEL);
    // A channel's average that hides a video (saved before 0.34.6) only
    // counts until the AI has seen the video itself.
    const current = rest.kind || rest.music || (rest.fromChannel && !shouldHide(rest));
    return sameModel && current ? rest : { ...rest, quick: OLD_MODEL };
  }

  // Music is never filtered, except in "Growth only", which keeps only
  // learn, make and think.
  function shouldHide(verdict, strictness) {
    if (!verdict) return false;
    if (verdict.user === "hide") return true;
    if (verdict.music) return strictness === "strict" && !verdict.user;
    const level = STRICTNESS[strictness] || STRICTNESS.balanced;
    return verdict.score < level.threshold;
  }

  // Compares scores with the hand-labelled benchmark (bench/benchmark.json).
  // scores: { [index]: number }.
  // kinds: { [index]: kind } as the model (or a rule) sorted them; compared
  // with each video's expected kind, overall and per expected kind.
  function summarizeBenchmark(videos, scores, strictness, kinds = {}) {
    let correct = 0;
    let junkCaught = 0;
    let junkTotal = 0;
    let keepKept = 0;
    let keepTotal = 0;
    let errorSum = 0;
    let answered = 0;
    const misses = [];
    videos.forEach((v, i) => {
      const score = scores[i];
      if (v.label === "junk") junkTotal++;
      else keepTotal++;
      if (typeof score !== "number") {
        misses.push({ title: v.title, label: v.label, target: v.target, score: null });
        return;
      }
      answered++;
      errorSum += Math.abs(score - v.target);
      const kind = kinds[i];
      const hidden = shouldHide(kind === "music" ? { ...MUSIC } : { score }, strictness);
      const right = (v.label === "junk") === hidden;
      if (right) correct++;
      else misses.push({ title: v.title, label: v.label, target: v.target, score, kind, want: v.kind });
      if (v.label === "junk" && hidden) junkCaught++;
      if (v.label !== "junk" && !hidden) keepKept++;
    });
    const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
    // Kind accuracy, for videos with an expected kind.
    const byKind = {};
    let kindRight = 0;
    let kindTotal = 0;
    const kindMisses = [];
    videos.forEach((v, i) => {
      if (!v.kind) return;
      const k = (byKind[v.kind] ||= { right: 0, total: 0 });
      k.total++;
      kindTotal++;
      if (kinds[i] === v.kind) {
        k.right++;
        kindRight++;
      } else kindMisses.push({ title: v.title, want: v.kind, got: kinds[i] || null });
    });
    for (const k of Object.values(byKind)) k.pct = pct(k.right, k.total);
    return {
      kindAccuracy: pct(kindRight, kindTotal),
      byKind,
      kindMisses,
      accuracy: pct(correct, videos.length),
      junkCaught: pct(junkCaught, junkTotal),
      keepKept: pct(keepKept, keepTotal),
      averageError: answered ? Math.round((errorSum / answered) * 10) / 10 : null,
      unanswered: videos.length - answered,
      misses,
    };
  }

  const api = {
    summarizeBenchmark,
    DEFAULT_MODEL,
    LEGACY_MODEL,
    OLD_MODEL,
    OLLAMA_URL,
    STRICTNESS,
    MUSIC,
    SCORE_VERSION,
    KINDS,
    scoreKey,
    PROMPT_VERSION,
    capScore,
    judged,
    artSettled,
    makingOf,
    ART_RULES,
    ART_SAGE,
    maybeEssay,
    lesson,
    surelyLesson,
    lessonBack,
    SAYS_ESSAY,
    keepFirst,
    unjunk,
    modern,
    modernKind,
    growthScore,
    GROWTH,
    QUALITIES,
    ANSWERS,
    GOALS,
    DEFAULT_REVIEW_MODEL,
    userLiked,
    userDisliked,
    normalTheme,
    parseThemes,
    parseWatchPage,
    parseTranscript,
    pickCaptionUrl,
    jsonAfter,
    SYSTEM_PROMPT,
    buildRequest,
    parseResponse,
    forModel,
    shouldHide,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT_FILTER = api;
})(globalThis);
