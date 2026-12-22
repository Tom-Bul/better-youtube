/* global BYT, BYT_FILTER, browser */
const $ = (id) => document.getElementById(id);

function save(key, value) {
  return browser.storage.sync.set({ [key]: value });
}

// Short names and plain explanations for the strictness levels. The
// thresholds themselves live in filter.js.
const STRICTNESS_TEXT = {
  lenient: { name: "Relaxed", hint: () => "Only clear junk goes: rage-bait, drama, clickbait, pranks." },
  balanced: { name: "Balanced", hint: () => "Junk goes, and so do low-effort fun, games and news. Good ones stay." },
  strict: { name: "Growth only", hint: () => "Only learning and deep dives stay. Fun, games, news and music are filtered too." },
};
const MODE_HINT = {
  hide: "Gone from the page. Click the counter in the corner to peek at them.",
  blur: "Blurred with the reason shown. Click one to see it anyway.",
};

const PROBLEMS = {
  offline: () => ({
    text: "Ollama isn't running, so only the fast rules are filtering. Open the Ollama app on your Mac, then reopen this panel.",
  }),
  ollama: () => ({ text: "Ollama answered with an error. Quit and reopen the Ollama app." }),
  origin: () => ({
    text: "Ollama is blocking the extension. Paste this in Terminal, then quit and reopen Ollama:",
    command: 'launchctl setenv OLLAMA_ORIGINS "moz-extension://*"',
  }),
  model: (s) => ({
    text: "The AI model isn't downloaded yet. Paste this in Terminal (it's about 3 GB):",
    command: `ollama pull ${s.model}`,
  }),
};

function setStatus(state, text) {
  $("status").dataset.state = state;
  $("statusText").textContent = text;
}

function showProblem(p) {
  $("problem").hidden = !p;
  if (!p) return;
  $("problemText").textContent = p.text;
  $("problemCommand").hidden = !p.command;
  $("problemCode").textContent = p.command || "";
}

async function showStatus(settings) {
  if (!settings.aiFilter) {
    setStatus("off", "Filter is off. Attention traps are still removed.");
    showProblem(null);
    return;
  }
  try {
    const s = await browser.runtime.sendMessage({ type: "status" });
    if (s.ok) {
      setStatus("ok", `Filtering with ${s.model}, on your Mac`);
      showProblem(null);
    } else {
      setStatus("bad", "AI not connected, rules only");
      showProblem((PROBLEMS[s.problem] || PROBLEMS.ollama)(s));
    }
  } catch (e) {
    setStatus("bad", "Couldn't reach the AI");
    showProblem(PROBLEMS.ollama());
  }
}

function segmented(container, value, onPick) {
  const buttons = [...container.querySelectorAll("button")];
  const select = (v) => {
    for (const b of buttons) {
      const on = b.dataset.value === v;
      b.setAttribute("aria-checked", String(on));
      b.classList.toggle("on", on);
    }
  };
  select(value);
  for (const b of buttons) {
    b.addEventListener("click", () => {
      select(b.dataset.value);
      onPick(b.dataset.value);
    });
  }
}

$("copyCommand").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("problemCode").textContent);
    $("copyCommand").textContent = "Copied";
  } catch (e) {
    $("copyCommand").textContent = "Select and copy";
  }
});

browser.storage.sync.get(BYT.DEFAULTS).then((stored) => {
  const settings = BYT.withDefaults(stored);

  const syncFilterSection = () => {
    $("filterSection").classList.toggle("off", !settings.aiFilter);
  };
  $("aiFilter").checked = settings.aiFilter;
  syncFilterSection();
  $("aiFilter").addEventListener("change", async (e) => {
    settings.aiFilter = e.target.checked;
    syncFilterSection();
    await save("aiFilter", settings.aiFilter);
    showStatus(settings);
  });

  $("myHome").checked = settings.myHome;
  $("myHome").addEventListener("change", (e) => save("myHome", e.target.checked));

  $("showScores").checked = settings.showScores;
  $("showScores").addEventListener("change", (e) => save("showScores", e.target.checked));

  // Strictness as three buttons, with a line saying what it means.
  for (const [value, { label, threshold }] of Object.entries(BYT_FILTER.STRICTNESS)) {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "radio");
    b.dataset.value = value;
    b.dataset.threshold = threshold;
    b.textContent = (STRICTNESS_TEXT[value] || { name: label.split(":")[0] }).name;
    $("strictness").append(b);
  }
  const strictnessHint = (v) => {
    const level = BYT_FILTER.STRICTNESS[v];
    const text = STRICTNESS_TEXT[v];
    $("strictnessHint").textContent = text && level ? text.hint(level.threshold) : (level && level.label) || "";
  };
  segmented($("strictness"), settings.strictness, (v) => {
    strictnessHint(v);
    save("strictness", v);
  });
  strictnessHint(settings.strictness);

  segmented($("filterMode"), settings.filterMode, (v) => {
    $("filterModeHint").textContent = MODE_HINT[v];
    save("filterMode", v);
  });
  $("filterModeHint").textContent = MODE_HINT[settings.filterMode];

  $("model").value = settings.model;
  // Saved while typing too: "change" only fires when the box loses focus,
  // and closing the panel by clicking away often skipped it, so the model
  // you typed was lost.
  let modelTimer = null;
  const saveModel = async () => {
    clearTimeout(modelTimer);
    const model = $("model").value.trim() || BYT.AI_DEFAULTS.model;
    if (model === settings.model) return;
    settings.model = model;
    await save("model", settings.model);
    showStatus(settings);
  };
  $("model").addEventListener("input", () => {
    clearTimeout(modelTimer);
    modelTimer = setTimeout(saveModel, 400);
  });
  $("model").addEventListener("change", saveModel);

  $("clearCache").addEventListener("click", async () => {
    await browser.runtime.sendMessage({ type: "clearCache" });
    $("clearCache").textContent = "Done, reload YouTube";
    $("clearCache").disabled = true;
  });

  for (const f of BYT.FEATURES) {
    const li = document.createElement("li");
    const label = document.createElement("label");
    const text = document.createElement("span");
    const name = document.createElement("strong");
    name.textContent = f.label;
    const hint = document.createElement("small");
    hint.textContent = f.hint;
    text.append(name, hint);
    const sw = document.createElement("span");
    sw.className = "switch small";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.setAttribute("role", "switch");
    box.checked = settings[f.key];
    box.addEventListener("change", () => save(f.key, box.checked));
    sw.append(box, document.createElement("span"));
    label.append(text, sw);
    li.append(label);
    $("features").append(li);
  }

  // Second look: a slower, better model re-checks videos when the fast
  // one is idle, best scores first.
  $("reviewOn").checked = settings.reviewOn !== false;
  $("reviewOn").addEventListener("change", async (e) => {
    settings.reviewOn = e.target.checked;
    await save("reviewOn", settings.reviewOn);
    showReview();
  });
  $("reviewModel").value = settings.reviewModel || BYT.AI_DEFAULTS.reviewModel || "";
  let reviewTimer = null;
  const saveReviewModel = async () => {
    clearTimeout(reviewTimer);
    const model = $("reviewModel").value.trim() || BYT.AI_DEFAULTS.reviewModel;
    if (model === settings.reviewModel) return;
    settings.reviewModel = model;
    await save("reviewModel", model);
    showReview();
  };
  $("reviewModel").addEventListener("input", () => {
    clearTimeout(reviewTimer);
    reviewTimer = setTimeout(saveReviewModel, 400);
  });
  $("reviewModel").addEventListener("change", saveReviewModel);
  $("copyReview").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("reviewCode").textContent);
      $("copyReview").textContent = "Copied";
    } catch (e) {
      $("copyReview").textContent = "Select and copy";
    }
  });

  showStatus(settings);
  showReview();
});

async function showReview() {
  const line = $("reviewStatus");
  const cmd = $("reviewCommand");
  cmd.hidden = true;
  let r = null;
  try {
    r = await browser.runtime.sendMessage({ type: "reviewStatus" });
  } catch (e) {
    r = null;
  }
  if (!r) {
    line.textContent = "";
    return;
  }
  if (!r.on) {
    line.textContent = "Off. Only the quick AI scores videos.";
    return;
  }
  if (!r.installed && r.problem) {
    line.textContent = "Can't reach Ollama right now, so the bigger model can't be checked. Is Ollama running?";
    return;
  }
  if (!r.installed) {
    line.textContent = `The bigger model isn't downloaded yet. Paste this in Terminal:`;
    $("reviewCode").textContent = `ollama pull ${r.model}`;
    cmd.hidden = false;
    return;
  }
  const parts = [`${r.done} checked again`];
  if (r.left) parts.push(`${r.left} to go`);
  parts.push(r.running ? "working now" : r.left ? "waits until the quick AI is idle" : "all caught up");
  line.textContent = parts.join(" · ");
}
