// Runs first on every youtube.com page. When a new version of Sprout is
// loaded while YouTube is open, Firefox starts it in the open tabs too, but
// everything the old version put on the page is still there, and none of it
// answers a click any more: the Sprout logo did nothing (Tom, 2026-12-24).
// So all of it goes, and this version draws its own. On a page that just
// opened there is nothing to clear.
(function () {
  const OURS = '[id^="byt-"], [class^="byt-"], [class*=" byt-"]';
  const html = document.documentElement;
  if (!html) return;
  const old = [...document.querySelectorAll(OURS)].filter((el) => el !== html);
  if (!old.length) return;
  // The dark theme Sprout switched on (darkText in home.js), not YouTube's own.
  if (html.hasAttribute("data-byt-dark")) html.removeAttribute("dark");
  // Swapped cards: YouTube's own parts were cut open for the folded corner.
  for (const part of document.querySelectorAll("[data-byt-swapped] > *")) part.style.removeProperty("clip-path");
  for (const el of old) el.remove();
  html.classList.remove(...[...html.classList].filter((c) => c.startsWith("byt-")));
  for (const el of document.querySelectorAll("*")) {
    for (const { name } of [...el.attributes]) if (name.startsWith("data-byt-")) el.removeAttribute(name);
  }
})();
