/* global browser */
// Checks the local AI setup and ticks off the steps that are done.
const $ = (id) => document.getElementById(id);
const ORDER = ["install", "origin", "model"];
// Which step a problem from the background's status check points at.
const FIRST_UNDONE = { offline: "install", ollama: "install", origin: "origin", model: "model" };

async function check() {
  $("overall").textContent = "checking…";
  $("overall").dataset.state = "";
  let s;
  try {
    s = await browser.runtime.sendMessage({ type: "status" });
  } catch (e) {
    s = { ok: false, problem: "ollama" };
  }
  if (s.model) $("pullCommand").textContent = `ollama pull ${s.model}`;
  const undone = s.ok ? ORDER.length : ORDER.indexOf(FIRST_UNDONE[s.problem] || "install");
  ORDER.forEach((step, i) => {
    const li = document.querySelector(`[data-step="${step}"]`);
    li.dataset.state = i < undone ? "done" : i === undone ? "current" : "";
  });
  $("overall").textContent = s.ok ? "ready" : "not yet";
  $("overall").dataset.state = s.ok ? "ok" : "todo";
  $("checkResult").textContent = s.ok
    ? `All set: ${s.model} is ready.`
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
$("check").addEventListener("click", check);
check();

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
