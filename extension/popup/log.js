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

const KIND_NAME = { deep: "deep dive", learn: "learning", news: "news", light: "fun", gaming: "gaming", music: "music", junk: "junk" };
const kindName = (k) => KIND_NAME[k] || k || "no answer";

// Small element helper: el("div", { className: "x" }, child, "text").
function el(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === "style") node.setAttribute("style", v);
    else if (v != null) node[k] = v;
  }
  for (const c of children.flat()) if (c != null && c !== false) node.append(c);
  return node;
}

// The numbers that matter, best first, in plain words.
const METRICS = [
  { key: "kindAccuracy", label: "Right category", unit: "%", better: "high", show: (e) => e.kindAccuracy },
  { key: "junkCaught", label: "Junk caught", unit: "%", better: "high", show: (e) => e.junkCaught },
  { key: "keepKept", label: "Good videos kept", unit: "%", better: "high", show: (e) => e.keepKept },
  { key: "msPerVideo", label: "Time per video", unit: " s", better: "low", show: (e) => (typeof e.msPerVideo === "number" ? Math.round(e.msPerVideo / 100) / 10 : null) },
];

function stat(m, value) {
  const pct = m.unit === "%" ? value : null;
  const tone = pct == null ? "" : pct >= 85 ? "good" : pct >= 70 ? "ok" : "bad";
  return el(
    "div",
    { className: `stat ${tone}` },
    el("span", { className: "stat-value" }, value == null ? "–" : `${value}${m.unit}`),
    el("span", { className: "stat-label" }, m.label),
    pct != null ? el("span", { className: "bar" }, el("span", { style: `width:${pct}%` })) : null
  );
}

function benchCard(e) {
  const when = new Date(e.at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const head = el("header", null, el("strong", null, e.model), el("span", { className: "muted" }, when));
  if (e.error) return el("article", { className: "bench-card failed" }, head, el("p", null, `Didn't finish: ${e.error}`));
  const kinds = Object.entries(e.byKind || {}).map(([k, v]) =>
    el(
      "span",
      { className: `kind-chip ${v.right === v.total ? "all" : v.right / v.total < 0.6 ? "low" : ""}` },
      `${kindName(k)} ${v.right}/${v.total}`
    )
  );
  const wrongKind = (e.kindMisses || []).map((m) =>
    el("li", null, el("span", { className: "said" }, `said ${kindName(m.got)}`), el("span", { className: "want" }, `should be ${kindName(m.want)}`), el("span", { className: "title" }, m.title))
  );
  const wrongCall = (e.misses || []).map((m) =>
    el(
      "li",
      null,
      el("span", { className: "said" }, m.score == null ? "no answer" : m.label === "junk" ? `kept it (${m.score})` : `hid it (${m.score})`),
      el("span", { className: "want" }, m.label === "junk" ? "it's junk" : "it's worth keeping"),
      el("span", { className: "title" }, m.title)
    )
  );
  const wrongTotal = wrongKind.length + wrongCall.length;
  return el(
    "article",
    { className: "bench-card" },
    head,
    el("div", { className: "stats" }, METRICS.map((m) => stat(m, m.show(e)))),
    kinds.length ? el("div", { className: "kinds" }, el("span", { className: "muted" }, "By category: "), kinds) : null,
    e.byRule ? el("p", { className: "muted small" }, `${e.byRule} of ${e.videos} were settled by the quick rules before the AI saw them.`) : null,
    wrongTotal
      ? el(
          "details",
          null,
          el("summary", null, `What it got wrong (${wrongTotal})`),
          wrongKind.length ? [el("h4", null, "Wrong category"), el("ul", { className: "misses" }, wrongKind)] : null,
          wrongCall.length ? [el("h4", null, "Wrong hide or keep"), el("ul", { className: "misses" }, wrongCall)] : null
        )
      : el("p", { className: "muted small" }, "Got everything right.")
  );
}

// The latest finished run of each model, side by side, best marked.
function benchCompare(runs) {
  const latest = new Map();
  for (const e of runs) if (!e.error && !latest.has(e.model)) latest.set(e.model, e);
  const models = [...latest.values()];
  if (models.length < 2) return null;
  const best = {};
  for (const m of METRICS) {
    const vals = models.map((e) => m.show(e)).filter((v) => v != null);
    if (vals.length) best[m.key] = m.better === "high" ? Math.max(...vals) : Math.min(...vals);
  }
  const table = el(
    "table",
    { className: "bench-compare" },
    el("thead", null, el("tr", null, el("th", null, ""), models.map((e) => el("th", null, e.model)))),
    el(
      "tbody",
      null,
      METRICS.map((m) =>
        el(
          "tr",
          null,
          el("th", null, m.label),
          models.map((e) => {
            const v = m.show(e);
            return el("td", { className: v != null && v === best[m.key] ? "best" : "" }, v == null ? "–" : `${v}${m.unit}`);
          })
        )
      )
    )
  );
  return el("div", null, el("h3", null, "Side by side (latest run of each)"), table);
}

let benchShown = "";
function renderBench() {
  const runs = current.entries.filter((x) => x.type === "benchmark").reverse();
  const running = current.entries.filter((x) => x.type === "benchmark-start").length > runs.length;
  // Redrawn only when a run finishes, so open "got wrong" lists stay open.
  const key = `${runs.length}:${running}:${runs[0] ? runs[0].at : ""}`;
  if (key === benchShown) return;
  benchShown = key;
  $("benchCompare").replaceChildren(benchCompare(runs) || "");
  const cards = runs.slice(0, 4).map(benchCard);
  const older = runs.slice(4);
  $("benchCards").replaceChildren(
    ...(cards.length ? cards : [el("p", { className: "muted" }, running ? "Running…" : "No benchmark yet.")]),
    older.length ? el("details", { className: "older" }, el("summary", null, `Older runs (${older.length})`), older.map(benchCard)) : ""
  );
}

// ---------- Small vs big model ----------
function fastText(v) {
  if (v.fast == null || v.fast === "") return "–";
  return typeof v.fast === "number" ? String(v.fast) : kindName(v.fast);
}
function bigText(v) {
  return `${kindName(v.music ? "music" : v.kind)}${typeof v.score === "number" ? ` · ${v.score}` : ""}`;
}
function disagrees(v) {
  if (v.fast == null || v.fast === "") return false;
  if (typeof v.fast === "number") return typeof v.score === "number" && Math.abs(v.fast - v.score) >= 2;
  return v.fast !== (v.music ? "music" : v.kind);
}
const USER_TEXT = { up: "raised", down: "lowered", kind: "set category", hide: "hid", good: "liked", junk: "hid" };

async function renderCompare() {
  let answer = null;
  try {
    answer = await browser.runtime.sendMessage({ type: "library", limit: 5000 });
  } catch (e) {
    answer = null;
  }
  const items = ((answer && answer.items) || []).filter((it) => it.verdict && it.verdict.refined);
  const rows = $("compareRows");
  if (!items.length) {
    $("compareSummary").replaceChildren(el("p", { className: "muted" }, "The bigger model hasn't checked any videos yet."));
    rows.replaceChildren();
    return;
  }
  const diff = items.filter((it) => disagrees(it.verdict));
  $("compareSummary").replaceChildren(
    el(
      "p",
      { className: "compare-line" },
      el("strong", null, `${items.length - diff.length} of ${items.length}`),
      " agree. ",
      el("strong", null, String(diff.length)),
      ` changed by the bigger model${items.length ? ` (${Math.round((diff.length / items.length) * 100)}%)` : ""}.`
    )
  );
  const sorted = [...diff, ...items.filter((it) => !disagrees(it.verdict))].slice(0, 200);
  rows.replaceChildren(
    ...sorted.map((it) => {
      const v = it.verdict;
      return el(
        "tr",
        { className: disagrees(v) ? "diff" : "" },
        el("td", null, el("a", { href: `https://www.youtube.com/watch?v=${encodeURIComponent(it.id)}`, target: "_blank" }, it.title || it.id), el("div", { className: "muted small" }, it.channel || "")),
        el("td", null, fastText(v)),
        el("td", null, bigText(v)),
        el("td", null, v.user ? USER_TEXT[v.user] || v.user : "")
      );
    })
  );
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
  if (Date.now() - compareAt > 30000) {
    compareAt = Date.now();
    renderCompare();
  }
}
let compareAt = 0;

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
