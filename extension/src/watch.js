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

  document.addEventListener("timeupdate", onTime, true);
  document.addEventListener("seeking", () => current && (current.lastTime = null), true);
  // Not on the first load: there the title is already this video's own.
  let arrived = false;
  document.addEventListener("yt-navigate-start", () => arrived && (before = shownTitle()));
  document.addEventListener("yt-navigate-finish", () => {
    arrived = true;
    start();
  });
  document.addEventListener("visibilitychange", () => document.hidden && flush(false));
  window.addEventListener("pagehide", () => flush(true));
  start();
})();
