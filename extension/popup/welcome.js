/* global browser */
// Checks the local AI setup and ticks off the steps that are done.
const $ = (id) => document.getElementById(id);
const ORDER = ["install", "origin", "model"];
// Show the steps for this computer: Windows or Mac (the Mac's are the default).
document.documentElement.dataset.os = /Win/i.test(navigator.platform || navigator.userAgent) ? "win" : "mac";
// Which step a problem from the background's status check points at.
const FIRST_UNDONE = { offline: "install", ollama: "install", origin: "origin", model: "model" };

let sageMissing = false;

async function check() {
  let s;
  try {
    s = await browser.runtime.sendMessage({ type: "status" });
  } catch (e) {
    s = { ok: false, problem: "ollama" };
  }
  if (s.model) $("pullCommand").textContent = `ollama pull ${s.model}`;
  // Everything is installed, but Scout can't answer.
  const stuck = s.problem === "memory" || s.problem === "failing";
  const undone = s.ok || stuck ? ORDER.length : ORDER.indexOf(FIRST_UNDONE[s.problem] || "install");
  ORDER.forEach((step, i) => {
    const li = document.querySelector(`[data-step="${step}"]`);
    li.dataset.state = i < undone ? "done" : i === undone ? "current" : "";
  });
  // Sage is a download of its own. As a small note under Scout's it was
  // missed: the second laptop's owner thought Scout was everything (Tom,
  // 2026-12-24). Switched off in the panel, its step isn't shown.
  const r = await browser.runtime.sendMessage({ type: "reviewStatus" }).catch(() => null);
  const sage = document.querySelector('[data-step="sage"]');
  sage.hidden = !!r && !r.on;
  sage.dataset.state = r && r.installed ? "done" : "";
  if (r && r.model) $("sageCommand").textContent = `ollama pull ${r.model}`;
  sageMissing = !!r && r.on && !r.installed;
  $("overall").textContent = s.ok ? "ready" : "not yet";
  $("overall").dataset.state = s.ok ? "ok" : "todo";
  $("checkResult").textContent = s.ok
    ? sageMissing
      ? "Scout is ready. Sage isn't downloaded yet: with 16 GB of memory or more, do that step too."
      : r && r.installed
        ? "All set: Scout and Sage are ready."
        : "All set: Scout is ready. You can switch Sage on later in Sprout's panel."
    : s.problem === "memory"
      ? "Everything is installed, but the AI doesn't fit in the free memory. Close some apps or tabs, then reload YouTube."
      : stuck
        ? `Everything is installed, but the AI's last answer was an error. Quit and reopen Ollama, then reload YouTube. (${s.detail})`
        : "Do the highlighted step, then check again.";
}

for (const b of document.querySelectorAll(".copy")) {
  b.addEventListener("click", async () => {
    const code = b.parentElement.querySelector("code").textContent;
    try {
      await navigator.clipboard.writeText(code);
      b.textContent = "Copied";
    } catch (e) {
      b.textContent = "Select and copy";
    }
  });
}
// Off, so the corner pill doesn't keep saying that Sage is missing.
$("skipSage").addEventListener("click", async () => {
  await browser.storage.sync.set({ reviewOn: false });
  check();
});
$("check").addEventListener("click", () => {
  $("overall").textContent = "checking…";
  $("overall").dataset.state = "";
  check();
});
check();
// Keep checking by itself while a step is open, so each one ticks off
// as soon as it's done (no need to come back and press a button).
setInterval(() => {
  if (document.visibilityState === "visible" && ($("overall").dataset.state === "todo" || sageMissing)) check();
}, 5000);

// Joining the shared list, if there is one.
const JOIN_ERRORS = {
  "wrong code": "That code didn't work. Check it and try again.",
  offline: "Couldn't reach the shared list. Check your internet and try again.",
  "no permission": "Sharing needs your OK in Firefox's prompt. Press Join again to see it.",
  "slow down": "Too many tries. Wait a few minutes and try again.",
  "code used up": "This code is already in use on 5 Sprouts. Ask for a new one.",
  removed: "This Sprout was taken off the shared list, so it can't join again.",
  busy: "The shared list is taking a break. Try again later.",
};
browser.runtime
  .sendMessage({ type: "shareStatus" })
  .then((st) => {
    if (!st || !st.available) return;
    $("shareWelcome").hidden = false;
    if (st.joined) {
      $("welcomeJoin").hidden = true;
      $("shareWelcome").querySelector(".note").textContent = "You're in. Sharing can be stopped or deleted any time in Sprout's panel.";
    }
  })
  .catch(() => {});
$("welcomeJoin").addEventListener("submit", (e) => {
  e.preventDefault();
  const code = $("welcomeCode").value.trim();
  const out = $("welcomeJoinResult");
  if (!code) {
    out.textContent = "Type the code first.";
    return;
  }
  // The permission prompt has to come straight from the click.
  const asked = browser.permissions ? browser.permissions.request({ data_collection: ["websiteContent", "browsingActivity"] }) : Promise.resolve(true);
  asked
    .catch(() => false)
    .then(async (ok) => {
      if (!ok) {
        out.textContent = JOIN_ERRORS["no permission"];
        return;
      }
      out.textContent = "Joining…";
      const r = await browser.runtime.sendMessage({ type: "shareSet", on: true, code }).catch(() => ({ ok: false, error: "offline" }));
      out.textContent = r && r.ok ? "You're in. Your good videos will be shared as your AI finds them." : JOIN_ERRORS[r && r.error] || "That didn't work. Try again in a bit.";
      if (r && r.ok) $("welcomeCode").value = "";
    });
});

// Icon chips on the legend's badges, drawn from the same icons as the real badges.
if (globalThis.BYT_UI) {
  for (const badge of document.querySelectorAll(".badge[data-kind]")) {
    const paths = BYT_UI.ICONS[badge.dataset.kind];
    if (!paths) continue;
    const NS = "http://www.w3.org/2000/svg";
    const chip = document.createElement("span");
    chip.className = "chip";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    for (const d of paths) {
      const p = document.createElementNS(NS, "path");
      p.setAttribute("d", d);
      svg.append(p);
    }
    chip.append(svg);
    badge.prepend(chip);
    const score = Number(badge.dataset.score);
    const v = badge.dataset.kind === "music" ? { music: true, score: 5 } : { score, kind: badge.dataset.kind };
    badge.style.setProperty("--tone", BYT_UI.tone(v));
    if (badge.dataset.mark) {
      const mark = document.createElementNS(NS, "svg");
      mark.setAttribute("viewBox", "0 0 24 24");
      mark.setAttribute("class", `mark ${badge.dataset.mark}`);
      if (badge.dataset.mark === "sage") {
        const c = document.createElementNS(NS, "circle");
        c.setAttribute("cx", "12");
        c.setAttribute("cy", "12");
        c.setAttribute("r", "10");
        mark.append(c);
      }
      const p = document.createElementNS(NS, "path");
      p.setAttribute("d", badge.dataset.mark === "sage" ? "M7.5 12.3l3 3 6-6.3" : "M5 12.5l4.5 4.5L19 7.5");
      mark.append(p);
      badge.append(mark);
    }
  }
}

// Restore from a backup file (Downloads/better-youtube/backup-….json).
// One from another YouTube account only goes in after a second click.
const backupFile = document.getElementById("backupFile");
const restoreResult = document.getElementById("restoreResult");
const restoreAnyway = document.getElementById("restoreAnyway");
let waitingFile = null;
async function restore(file, sure) {
  restoreAnyway.hidden = true;
  waitingFile = null;
  restoreResult.textContent = "Restoring…";
  const r = await browser.runtime.sendMessage({ type: "importBackup", file, sure });
  if (r && r.otherAccount) {
    restoreResult.textContent = `Nothing was restored yet. This backup is from ${r.from ? `another YouTube account (${r.from})` : "before accounts, so it's the first account's"}, and you're in ${r.to}'s library. Restoring would mix the two.`;
    restoreResult.className = "note bad";
    waitingFile = file;
    restoreAnyway.hidden = false;
    return;
  }
  const more = r && r.newStart ? " This file is from a library that began after a reinstall. If you had more before, restore that one too: the file without new-start in its name, or a new-start one with an earlier date." : "";
  restoreResult.textContent = r && r.ok ? restoredText(r) + more : `That didn't work: ${(r && r.error) || "unknown error"}.`;
  restoreResult.className = r && r.ok ? "note ok" : "note bad";
}
if (backupFile && typeof browser !== "undefined") {
  backupFile.addEventListener("change", async () => {
    const file = backupFile.files && backupFile.files[0];
    if (!file) return;
    try {
      const backup = JSON.parse(await file.text());
      // Files from before 0.38 only say it in their name.
      if (backup && /new-start/.test(file.name)) backup.newStart = true;
      await restore(backup, false);
    } catch (e) {
      if (globalThis.BYT_REPORT) globalThis.BYT_REPORT(`restore: ${e.message || e}`, e.stack);
      restoreResult.textContent = "That file isn't a Sprout backup, or it's broken. There are more copies in Downloads/better-youtube/backups: one for each of the last seven days and one for each month.";
      restoreResult.className = "note bad";
    }
    backupFile.value = "";
  });
  restoreAnyway.addEventListener("click", () => {
    if (waitingFile) restore(waitingFile, true).catch(() => (restoreResult.textContent = "That didn't work. Try again."));
  });
  browser.runtime
    .sendMessage({ type: "install" })
    .then((info) => {
      if (!info) return;
      document.getElementById("temporaryNote").hidden = !info.temporary;
      // Right after a fresh install the restore box comes first and stands out.
      if (info.reason === "install") document.getElementById("restore").classList.add("first");
    })
    .catch(() => {});
}

// Says what really happened: what came back, and what was already here.
function restoredText(r) {
  const c = r.counts;
  if (!c) return `Done: ${r.scores} scores and ${r.records} saved videos are back. Reload YouTube to see them.`;
  const NAMES = { videos: "videos", scores: "scores", marks: "of your marks", watched: "watched records" };
  const list = (pick) =>
    Object.keys(NAMES)
      .filter((k) => c[k] && pick(c[k]) > 0)
      .map((k) => `${pick(c[k])} ${NAMES[k]}`)
      .join(", ");
  const back = list((x) => x.restored || 0);
  const here = Object.values(c).reduce((sum, x) => sum + ((x && x.alreadyHere) || 0), 0);
  if (!back) {
    const all = list((x) => x.alreadyHere || 0);
    return `Nothing was missing. Everything was still here${all ? `: ${all}` : ""}.`;
  }
  return `Brought back ${back}${here ? ` (${here} were already here)` : ""}. Reload YouTube to see them.`;
}
