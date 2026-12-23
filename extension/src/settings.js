// Shared between the content script, the popup and the tests.
// Each feature is a switch. When a switch is on, the content script puts
// the class `byt-<key>` on <html>, and hide.css does the hiding.

(function (root) {
  const FEATURES = [
    {
      key: "shorts",
      label: "Hide Shorts",
      hint: "Removes Shorts shelves, the Shorts tab and Shorts in search. Opening a Shorts link plays it as a normal video instead.",
      default: true,
    },
    {
      key: "homeFeed",
      label: "Replace the home feed",
      hint: "No endless wall of recommendations on the home page. Search, or go to your subscriptions.",
      default: false,
    },
    {
      key: "sidebar",
      label: "Hide recommendations next to videos",
      hint: "Removes the 'up next' column on the watch page. Playlists stay.",
      default: false,
    },
    {
      key: "endscreen",
      label: "Hide end screens",
      hint: "No video wall or clickable thumbnails when a video finishes.",
      default: true,
    },
    {
      key: "autoplay",
      label: "Turn off autoplay",
      hint: "The next video does not start by itself.",
      default: true,
    },
    {
      key: "notifications",
      label: "Hide the notification count",
      hint: "The bell stays, the red number goes.",
      default: true,
    },
    {
      key: "comments",
      label: "Hide comments",
      hint: "Comment sections are often where the negativity lives.",
      default: false,
    },
  ];

  // Settings for the AI filter (step 2).
  const AI_DEFAULTS = {
    aiFilter: true, // score recommended videos with the local model
    strictness: "balanced", // lenient | balanced | strict (see filter.js)
    filterMode: "hide", // hide | blur
    swapFiltered: true, // a filtered video fades into a good one from your library
    model: "gemma4:e2b-it-qat",
    showScores: true, // small score badge on each card and a status chip
    myHome: false, // youtube.com home shows your shelves and library (home.js)
    musicMode: "all", // the switch in YouTube's top bar: "all", "hide" or "only" music
    reviewOn: true, // a slower, better model re-checks videos when the fast one is idle
    reviewModel: "gemma4:e4b-it-qat",
  };

  const DEFAULTS = {
    ...Object.fromEntries(FEATURES.map((f) => [f.key, f.default])),
    ...AI_DEFAULTS,
  };

  function withDefaults(stored) {
    const out = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS)) {
      if (stored && typeof stored[key] === typeof DEFAULTS[key]) out[key] = stored[key];
    }
    return out;
  }

  // /shorts/<id> -> /watch?v=<id>, or null if the URL is not a Short.
  function shortsToWatch(url) {
    const u = new URL(url);
    const m = u.pathname.match(/^\/shorts\/([A-Za-z0-9_-]{6,})\/?$/);
    if (!m) return null;
    return `${u.origin}/watch?v=${m[1]}`;
  }

  const api = { FEATURES, AI_DEFAULTS, DEFAULTS, withDefaults, shortsToWatch };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT = api;
})(globalThis);
