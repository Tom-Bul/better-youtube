/* global BYT_ACCOUNT, browser */
// Watch tracking for the home page: which videos you open and how far you
// get. Sent to the background, which keeps it in this browser on your Mac
// and nowhere else. Ads are not counted.
(function () {
  const REPORT_MS = 10000;
  const FIRST_MS = 3000; // a video opened from a link gets its badge soon
  let current = null; // { id, lastTime, played, sentOpen }
  let timer = null;
  let first = null;
  let before = ""; // the title the page showed before this video

  const videoId = () => (location.pathname === "/watch" ? new URLSearchParams(location.search).get("v") : null);
  const player = () => document.querySelector("#movie_player");
  const media = () => document.querySelector("#movie_player video, video.html5-main-video");
  const inAd = () => {
    const p = player();
    return !!(p && (p.classList.contains("ad-showing") || p.classList.contains("ad-interrupting")));
  };

  const shownTitle = () =>
    (
      (document.querySelector("ytd-watch-metadata h1, h1.ytd-watch-metadata") || {}).textContent ||
      document.title.replace(/^\(\d+\) /, "").replace(/( - |^)YouTube$/, "")
    ).trim();

  // Nothing while the page still shows (or already shows) another video:
  // its title would be saved, and scored, as this one's. On a slow line the
  // page can know the new video before its title changes, so the title from
  // before counts only when it's still there after a while.
  const SAME_TITLE_MS = 20000;
  function pageInfo({ id, at }) {
    const flexy = document.querySelector("ytd-watch-flexy[video-id]");
    if (videoId() !== id || (flexy && flexy.getAttribute("video-id") !== id)) return { title: "", channel: "" };
    const title = shownTitle();
    if (title && title === before && Date.now() - at < SAME_TITLE_MS) return { title: "", channel: "" };
    const channel = (document.querySelector("ytd-watch-metadata #owner #channel-name a, #owner #channel-name a") || {}).textContent || "";
    return { title, channel: channel.trim() };
  }

  function send(report) {
    BYT_ACCOUNT.send({ type: "watch", report }).catch(() => {});
  }

  function flush(final) {
    if (!current) return;
    const v = media();
    const report = { id: current.id, played: current.played };
    current.played = 0;
    if (v && !inAd() && Number.isFinite(v.duration) && v.duration > 0) {
      report.pos = v.currentTime;
      report.duration = v.duration;
    }
    if (!current.sentOpen) {
      // Wait until the page shows this video's title, so a direct link
      // can still go into the library.
      const info = pageInfo(current);
      if (!info.title && !final) return;
      Object.assign(report, info, { opened: true });
      if (report.duration) {
        const s = Math.round(report.duration);
        report.durationText = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
      }
      current.sentOpen = true;
      if (info.title) before = info.title;
    }
    if (report.opened || report.played || report.pos !== undefined) send(report);
  }

  // Counts seconds actually played (not skipped) since the last report.
  function onTime() {
    const v = media();
    if (!current || !v || inAd()) return;
    const t = v.currentTime;
    if (current.lastTime !== null) {
      const step = t - current.lastTime;
      if (step > 0 && step < 2) current.played += step;
    }
    current.lastTime = t;
  }

  function start() {
    const id = videoId();
    if (current && current.id === id) return;
    flush(true);
    current = id ? { id, at: Date.now(), lastTime: null, played: 0, sentOpen: false } : null;
    clearInterval(timer);
    clearTimeout(first);
    if (!current) return;
    timer = setInterval(() => flush(false), REPORT_MS);
    first = setTimeout(() => flush(false), FIRST_MS);
  }

  // ---------- A picture that stays frozen ----------
  // Tom, 2026-12-25: paused, another tab, back, play: the sound went on, the
  // picture didn't, and skipping ahead didn't help, only a refresh. Zen and
  // Firefox have reports of the same without Sprout. Once you're back from
  // another tab, the first new picture ends the watch. When the sound runs on
  // for a few seconds without one, the picture is taken off the page for a
  // moment, which makes the browser set it up anew, and the numbers go to the
  // log: they tell if pictures stopped being made or only being shown.
  const FROZEN_S = 4;
  const MOVING = 3; // new pictures; the last one can be drawn again by itself
  const REDRAW_MS = 120;
  let still = null; // { v, t, painted, decoded, presented, away, tries }
  let hiddenAt = 0;
  let awayMs = 0; // of the last time away, until a picture has moved since
  const counts = (v) => ({ t: v.currentTime, painted: v.mozPaintedFrames, decoded: v.mozDecodedFrames, presented: v.mozPresentedFrames });
  const onScreen = (v) => {
    const r = v.getBoundingClientRect();
    return r.width > 0 && r.bottom > 0 && r.top < window.innerHeight;
  };
  function watchPicture(e) {
    const v = media();
    if (awayMs && v && (!e || e.target === v) && v.mozPaintedFrames !== undefined) still = { v, tries: 0, ...counts(v) };
  }
  function checkPicture() {
    const v = still && media();
    if (!v) return;
    const now = counts(v);
    const said = { away: Math.round(awayMs / 1000), sound: +(now.t - still.t).toFixed(1), decoded: now.decoded - still.decoded, presented: now.presented - still.presented };
    if (v === still.v && now.painted - still.painted >= MOVING) {
      if (still.tries) BYT_ACCOUNT.send({ type: "frozenPicture", ...said, helped: true }).catch(() => {});
      still = null;
      awayMs = 0;
      return;
    }
    // Only a picture that should be moving counts. Fewer pictures than before
    // is another video in the same player; none at all is a browser set to
    // keep that number to itself.
    const ran = now.t - still.t;
    if (v !== still.v || !now.painted || now.painted < still.painted || document.hidden || v.paused || v.seeking || inAd() || !onScreen(v) || ran < 0 || ran > 2 * FROZEN_S * v.playbackRate) {
      still = { v, tries: v === still.v ? still.tries : 0, ...now };
      return;
    }
    if (ran < FROZEN_S * v.playbackRate) return;
    BYT_ACCOUNT.send({ type: "frozenPicture", ...said, helped: still.tries ? false : null }).catch(() => {});
    if (still.tries) {
      still = null; // it didn't help: leave the player alone
      awayMs = 0;
      return;
    }
    still = { v, tries: 1, ...now };
    const display = v.style.getPropertyValue("display");
    const priority = v.style.getPropertyPriority("display");
    v.style.setProperty("display", "none");
    // Unless YouTube has set one of its own meanwhile.
    setTimeout(() => v.style.display === "none" && v.style.setProperty("display", display, priority), REDRAW_MS);
  }

  document.addEventListener("timeupdate", onTime, true);
  document.addEventListener("timeupdate", checkPicture, true);
  document.addEventListener("play", watchPicture, true);
  document.addEventListener(
    "seeking",
    (e) => {
      if (current) current.lastTime = null;
      // Seconds skipped are not seconds the sound ran on.
      if (still && e.target === still.v) still = { ...still, ...counts(still.v) };
    },
    true
  );
  // Not on the first load: there the title is already this video's own.
  let arrived = false;
  document.addEventListener("yt-navigate-start", () => arrived && (before = shownTitle()));
  document.addEventListener("yt-navigate-finish", () => {
    arrived = true;
    start();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      hiddenAt = Date.now();
      return flush(false);
    }
    if (hiddenAt) awayMs = Date.now() - hiddenAt;
    watchPicture();
  });
  window.addEventListener("pagehide", () => flush(true));
  start();
})();
