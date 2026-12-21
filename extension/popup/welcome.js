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
