// Kinds of music, found by quick rules on the title and the channel name
// (no AI: music is never scored). Used for the cards on the Sprout page in
// music mode, in place of channel names, which are mostly mix channels.
// The first rule that matches wins, so the sharper kinds come first.
(function (root) {
  "use strict";
  const KINDS = [
    { key: "soundtracks", name: "Soundtracks", words: ["soundtrack", "o\\.?s\\.?t", "original score", "film score", "movie music", "game music", "video game", "theme from", "main theme", "hans zimmer", "john williams", "ennio morricone", "joe hisaishi", "howard shore", "ramin djawadi", "ludwig g[oö]ransson", "ghibli", "muzyka filmowa"] },
    { key: "live", name: "Live sessions", words: ["live at", "live from", "live session", "live in", "\\(live\\)", "\\[live\\]", "tiny desk", "kexp", "colors show", "a colors", "audiotree", "boiler room", "sofar", "live lounge", "unplugged", "in concert", "full concert", "full performance", "na żywo", "koncert"] },
    { key: "lofi", name: "Lo-fi and chill", words: ["lo-?fi", "chillhop", "chill ?hop", "chill beats", "chill mix", "chillwave", "beats to", "jazzy beats", "vaporwave", "city pop"] },
    { key: "jazz", name: "Jazz", words: ["jazz", "bossa", "swing", "bebop", "smooth sax", "saxophone", "coltrane", "miles davis", "bill evans", "thelonious", "chet baker", "jazzhop"] },
    { key: "classical", name: "Classical", words: ["classical", "symphon*", "concerto", "sonata", "nocturne", "prelude", "etude", "étude", "requiem", "orchestra", "philharmon*", "string quartet", "op\\. ?\\d+", "bwv", "k\\. ?\\d{3}", "bach", "mozart", "beethoven", "chopin", "debussy", "satie", "vivaldi", "tchaikovsky", "rachmaninoff", "brahms", "schubert", "liszt", "haydn", "violin", "cello", "harpsichord", "baroque", "muzyka klasyczna", "fortepian"] },
    { key: "ambient", name: "Ambient", words: ["ambient", "ambience", "ambiance", "soundscape", "atmospher*", "drone", "rain sounds", "rain and", "thunder", "ocean waves", "nature sounds", "white noise", "brown noise", "432 ?hz", "528 ?hz", "meditation", "sleep music", "deep sleep", "relaxing music", "healing", "space music", "dark academia", "liminal", "dreamy", "ethereal"] },
    { key: "focus", name: "Focus and study", words: ["focus", "study", "studying", "concentrat*", "deep work", "productiv*", "work music", "music for work", "coding", "programming", "reading music", "do nauki", "do pracy"] },
    { key: "electronic", name: "Electronic", words: ["techno", "house mix", "deep house", "tech house", "trance", "edm", "drum and bass", "drum & bass", "dnb", "dubstep", "synthwave", "retrowave", "darkwave", "electronic", "electronica", "idm", "breakbeat", "downtempo", "trip.?hop"] },
    { key: "hiphop", name: "Hip-hop", words: ["hip.?hop", "rap\\b", "\\bftp\\b", "freestyle", "trap\\b", "boom bap", "mac miller", "kendrick", "kanye", "drake", "j\\. ?cole", "tyler, the creator", "mf doom", "nujabes", "travis scott"] },
    { key: "rock", name: "Rock", words: ["\\brock\\b", "metal", "punk", "grunge", "shoegaze", "post-rock", "indie rock", "alt rock", "guitar solo", "nirvana", "radiohead", "pink floyd", "led zeppelin", "queen\\b", "arctic monkeys"] },
  ];
  // A word matches only as a whole word (an "s" may follow: soundtracks);
  // one that ends in "*" also as the start of a longer one (symphon*).
  // Short words would hide in others: "ost" in "Ostatni", "bach" in
  // "Bachata".
  const pattern = (w) => (w.endsWith("*") ? w.slice(0, -1) : `(?:${w})s?(?![\\p{L}\\p{N}])`);
  const tests = KINDS.map((k) => ({ ...k, re: new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${k.words.map(pattern).join("|")})`, "iu") }));

  // title, channel: strings. Returns a key from KINDS, or "other".
  function musicKind(title, channel) {
    // YouTube's own mixes list several artists, "X, Y and more": no help.
    if (/\band more$/i.test(String(channel || "").trim())) channel = "";
    const text = `${title || ""} \u2016 ${channel || ""}`;
    for (const k of tests) if (k.re.test(text)) return k.key;
    return "other";
  }
  // A whole list at once: a vague title takes the kind most of its
  // channel's other music has (two or more, and more than half of them).
  // items: [{ id, title, channel }]. Returns Map id -> { kind, how },
  // how: "title", "channel" or "none".
  function musicKinds(items) {
    const out = new Map();
    const byChannel = new Map();
    for (const it of items) {
      const kind = musicKind(it.title, "");
      const fromBoth = kind === "other" ? musicKind(it.title, it.channel) : kind;
      out.set(it.id, { kind: fromBoth, how: fromBoth === "other" ? "none" : "title" });
      const ch = String(it.channel || "").toLowerCase();
      if (!ch) continue;
      if (!byChannel.has(ch)) byChannel.set(ch, []);
      byChannel.get(ch).push(it.id);
    }
    for (const ids of byChannel.values()) {
      const known = ids.map((id) => out.get(id).kind).filter((k) => k !== "other");
      if (known.length < 2) continue;
      const count = new Map();
      for (const k of known) count.set(k, (count.get(k) || 0) + 1);
      const [best, n] = [...count].sort((a, b) => b[1] - a[1])[0];
      if (n * 2 <= known.length) continue;
      for (const id of ids) if (out.get(id).kind === "other") out.set(id, { kind: best, how: "channel" });
    }
    return out;
  }
  const nameOf = (key) => (KINDS.find((k) => k.key === key) || { name: "Other music" }).name;

  const isKind = (key) => key === "other" || KINDS.some((k) => k.key === key);

  // What the rules can't tell, Scout is asked once (background.js,
  // nameMusic): a short prompt of its own, one line per video.
  const PROMPT = `You sort music videos by kind, from the title and the channel. Pick the one kind that fits best:
soundtracks: music from films, series and games, also covers of it.
live: a concert, a live session, a set played for an audience.
lofi: lo-fi and chill beats.
jazz: jazz, bossa nova, swing.
classical: classical, choral and early music, solo piano pieces.
ambient: calm or atmospheric music to rest, sleep or meditate to, nature sounds.
focus: playlists made for working or studying.
electronic: techno, house, trance, synth music.
hiphop: hip-hop and rap.
rock: rock, metal, punk, indie.
other: anything else (pop, folk, world music), or when the title and channel don't tell.
Use what you know about the artist. Don't guess from a mood alone: then it is other.`;
  const LINES = `
Answer with one line per video and nothing else: its key and the kind. Like this:
v0 jazz
v1 other`;
  const JSON_NOTE = `
Reply with JSON only, like {"v0": "jazz", "v1": "other"}.`;
  const clean = (text, max) => String(text || "").replace(/\s+/g, " ").trim().slice(0, max);

  function buildRequest(videos, model, opts = {}) {
    const keys = videos.map((v, i) => `v${i}`);
    const format = {
      type: "object",
      properties: Object.fromEntries(keys.map((k) => [k, { type: "string", enum: [...KINDS.map((x) => x.key), "other"] }])),
      required: keys,
    };
    return {
      model,
      stream: false,
      think: false,
      ...(opts.json ? { format } : {}),
      keep_alive: "30m",
      // The same context size as for scoring: another one reloads the model.
      options: { temperature: 0, num_ctx: 4096, num_predict: 60 + (opts.json ? 16 : 10) * videos.length },
      messages: [
        { role: "system", content: PROMPT + (opts.json ? JSON_NOTE : LINES) },
        { role: "user", content: videos.map((v, i) => `${keys[i]}: "${clean(v.title, 150)}" (${clean(v.channel, 40) || "unknown channel"})`).join("\n") },
      ],
    };
  }

  // Returns { [id]: { musicKind } }; lines with an unknown kind are left out.
  function parseResponse(videos, body) {
    const content = body && body.message && body.message.content;
    const out = {};
    if (typeof content !== "string") return out;
    for (const [, i, said] of content.matchAll(/\bv(\d+)[^\p{L}\p{N}\n]*(\p{L}[\p{L} -]*)/giu)) {
      const word = said.toLowerCase().replace(/[^a-z]/g, "").replace(/^soundtrack$/, "soundtracks");
      const video = videos[Number(i)];
      if (video && !out[video.id] && isKind(word)) out[video.id] = { musicKind: word };
    }
    return out;
  }

  const api = { musicKind, musicKinds, nameOf, isKind, buildRequest, parseResponse, KINDS: KINDS.map(({ key, name }) => ({ key, name })) };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT_MUSICKIND = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
