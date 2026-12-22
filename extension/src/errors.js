// Catches Sprout's own errors on every page it runs in (YouTube, the
// panel, the welcome and log pages) and writes them into Sprout's log, so
// a problem you saw can be found later in the saved log file.
(function () {
  if (typeof browser === "undefined" || globalThis.__bytErrors) return;
  globalThis.__bytErrors = true;
  const base = browser.runtime.getURL("");
  const onYouTube = location.protocol !== "moz-extension:";
  const where = onYouTube ? `youtube ${location.pathname.split("/")[1] || "home"}` : location.pathname.replace(/^\/(popup\/)?/, "");
  const seen = new Set();
  let sent = 0;
  // On YouTube only errors from Sprout's own files count, not YouTube's.
  const ours = (text) => !onYouTube || String(text || "").includes(base);

  function report(kind, message, stack) {
    const text = String(message || "unknown error").slice(0, 300);
    if (seen.has(text) || sent >= 20) return; // once each, and not a flood
    seen.add(text);
    sent++;
    browser.runtime
      .sendMessage({ type: "pageError", where, kind, message: text, stack: String(stack || "").replace(new RegExp(base, "g"), "/").slice(0, 600) })
      .catch(() => {});
  }
  globalThis.BYT_REPORT = (message, stack) => report("caught", message, stack);

  window.addEventListener("error", (e) => {
    const stack = e.error && e.error.stack;
    if (ours(e.filename) || ours(stack)) report("error", `${e.message} (${String(e.filename || "").replace(base, "/")}:${e.lineno})`, stack);
  });
  window.addEventListener("unhandledrejection", (e) => {
    const r = e.reason;
    const stack = r && r.stack;
    if (ours(stack)) report("promise", (r && r.message) || r, stack);
  });
})();
