/* global browser */
// Shows the background script's log and saves it as a file.
const $ = (id) => document.getElementById(id);
let current = { entries: [], version: "" };

const sec = (ms) => (typeof ms === "number" ? `${(ms / 1000).toFixed(1)} s` : "");
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// Log entries that are a request to the model.
const isRequest = (e) => ["scored", "full-check", "second-opinion", "review", "goals"].includes(e.type);

function td(text, cls) {
  const el = document.createElement("td");
  el.textContent = text == null ? "" : String(text);
  if (cls) el.className = cls;
  return el;
}

function renderBench() {
  const rows = $("benchRows");
  rows.textContent = "";
  for (const e of current.entries.filter((x) => x.type === "benchmark").reverse()) {
    const tr = document.createElement("tr");
    const kindLine = e.byKind
      ? "Kinds right: " +
        Object.entries(e.byKind)
          .map(([k, v]) => `${k} ${v.right}/${v.total}`)
          .join(", ")
      : "";
    const wrong = [
      ...(e.misses || []).map(
        (m) => `${m.score == null ? "?" : m.score}${m.kind ? ` ${m.kind}` : ""} (want ${m.label} ~${m.target})  ${m.title}`
      ),
      kindLine,
      ...(e.kindMisses || []).map((m) => `kind ${m.got || "?"}, want ${m.want}:  ${m.title}`),
    ]
      .filter(Boolean)
      .join("\n");
    tr.append(
      td(new Date(e.at).toLocaleTimeString()),
      td(e.byRule ? `${e.model} (+ ${e.byRule} by rules)` : e.model),
      td(e.error ? `failed: ${e.error}` : `${e.accuracy}%${e.kindAccuracy != null ? ` · kinds ${e.kindAccuracy}%` : ""}`),
      td(e.junkCaught != null ? `${e.junkCaught}%` : ""),
      td(e.keepKept != null ? `${e.keepKept}%` : ""),
      td(e.averageError),
      td(`${sec(e.msPerVideo)} per video`),
      td(wrong, "details")
    );
    rows.append(tr);
  }
}

function details(e) {
  if (e.type === "error") return e.error;
  if (e.type === "cache") return `${e.fromCache} of ${e.videos} already scored`;
  if (e.type === "channel") return `${e.videos} scored from their channel's history, no model needed`;
  if (e.type === "feedback") return `you said ${e.vote} (AI gave ${e.aiScore}): ${e.title}`;
  if (e.type === "unreadable") return `answer: ${e.raw}`;
  if (e.results) {
    const lines = e.results.map(
      (r) => `${r.score == null ? "?" : r.score}${r.kind && r.kind !== "music" ? ` ${r.kind}` : ""}  ${r.title}${r.why ? `  (${r.why})` : ""}`
    );
    if (e.type === "second-opinion") lines[0] = `alone: ${lines[0]} (averaged with the batch score)`;
    return lines.join("\n");
  }
  return "";
}

function render() {
  const entries = current.entries.slice().reverse();
  const scored = current.entries.filter(isRequest);
  const last = scored.slice(-20);
  const errors = current.entries.filter((e) => e.type === "error" || e.type === "unreadable");
  // Averaged apart: a full check covers one video with its page and
  // thumbnail, so mixing them would hide how fast each one is.
  const perVideoOf = (list) => avg(list.slice(-20).map((e) => e.totalMs / e.videos));
  const perVideo = perVideoOf(scored.filter((e) => e.type !== "full-check" && e.type !== "review" && e.type !== "goals"));
  const perFull = perVideoOf(scored.filter((e) => e.type === "full-check"));
  const reviews = scored.filter((e) => e.type === "review");
  const perReview = perVideoOf(reviews);
  const changed = reviews.filter((e) => e.results && e.results[0] && e.results[0].fast != null && String(e.results[0].fast) !== String(e.results[0].kind || e.results[0].score)).length;
  $("summary").textContent = [
    `Version ${current.version}`,
    `${scored.length} requests, ${errors.length} errors`,
    current.corrections && current.corrections.length ? `${current.corrections.length} corrections from you` : null,
    perVideo != null ? `quick scoring: ${sec(perVideo)} per video` : null,
    perFull != null ? `full checks: ${sec(perFull)} per video` : null,
    perReview != null ? `review model: ${sec(perReview)} per video, changed the kind of ${changed} of ${reviews.length}` : null,
    last.length ? `output speed ${avg(last.map((e) => e.tokensPerSecond || 0)).toFixed(1)} tokens/s` : null,
    last.length ? `model load ${sec(avg(last.map((e) => e.ollamaLoadMs || 0)))} avg` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  renderBench();
  const rows = $("rows");
  rows.textContent = "";
  for (const e of entries) {
    const tr = document.createElement("tr");
    tr.className = e.type;
    tr.append(
      td(new Date(e.at).toLocaleTimeString()),
      td(e.type),
      td(e.videos),
      td(sec(e.queueMs)),
      td(
        isRequest(e) || e.type === "unreadable"
          ? `${sec(e.totalMs)} (load ${sec(e.ollamaLoadMs)}, read ${e.promptTokens} tok in ${sec(
              e.promptMs
            )}, wrote ${e.outputTokens} tok in ${sec(e.outputMs)})`
          : sec(e.totalMs)
      ),
      td(e.tokensPerSecond ? `${e.tokensPerSecond} tok/s` : ""),
      td(details(e), "details")
    );
    rows.append(tr);
  }
}

async function load() {
  current = await browser.runtime.sendMessage({ type: "getLog" });
  render();
}

$("refresh").addEventListener("click", load);

browser.storage.sync.get({ model: "gemma4:e2b-it-qat" }).then(({ model }) => {
  const others = ["gemma4:e2b-it-qat", "gemma4:12b", "gemma3:4b"].filter((m) => m !== model);
  $("benchModels").value = [model, ...others].join(", ");
});
$("runBench").addEventListener("click", async () => {
  const models = $("benchModels")
    .value.split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  if (!models.length) return;
  $("runBench").disabled = true;
  $("runBench").textContent = "Running… (results appear below)";
  const res = await browser.runtime.sendMessage({ type: "benchmark", models });
  $("runBench").disabled = false;
  $("runBench").textContent = res && res.error ? res.error : "Run benchmark";
  load();
});
$("clear").addEventListener("click", async () => {
  await browser.runtime.sendMessage({ type: "clearLog" });
  load();
});
// Saved to Downloads/better-youtube/, always the same file name, so one
// small folder holds the latest log.
$("save").addEventListener("click", async () => {
  const blob = new Blob([JSON.stringify(current, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  try {
    await browser.downloads.download({
      url,
      filename: "better-youtube/better-youtube-log.json",
      conflictAction: "overwrite",
      saveAs: false,
    });
    $("save").textContent = "Saved to Downloads/better-youtube";
  } catch (e) {
    $("save").textContent = `Couldn't save: ${e.message || e}`;
  }
  setTimeout(() => URL.revokeObjectURL(url), 10000);
});

load();
setInterval(load, 5000);
