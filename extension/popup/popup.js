/* global BYT, BYT_FILTER, browser */
const list = document.getElementById("features");
const $ = (id) => document.getElementById(id);

function save(key, value) {
  return browser.storage.sync.set({ [key]: value });
}

const PROBLEMS = {
  offline: () =>
    "Ollama isn't running. Open the Ollama app on your Mac, then reopen this panel.",
  ollama: () => "Ollama answered with an error. Try restarting the Ollama app.",
  origin: () =>
    'Ollama is blocking the extension. In Terminal run: launchctl setenv OLLAMA_ORIGINS "moz-extension://*" then quit and reopen Ollama.',
  model: (s) => `The model isn't downloaded yet. In Terminal run: ollama pull ${s.model}`,
};

async function showStatus() {
  const el = $("status");
  try {
    const s = await browser.runtime.sendMessage({ type: "status" });
    if (s.ok) {
      el.textContent = `Connected to ${s.model}.`;
      el.className = "status ok";
    } else {
      el.textContent = (PROBLEMS[s.problem] || PROBLEMS.ollama)(s);
      el.className = "status bad";
    }
  } catch (e) {
    el.textContent = "Couldn't check the local AI.";
    el.className = "status bad";
  }
}

browser.storage.sync.get(BYT.DEFAULTS).then((stored) => {
  const settings = BYT.withDefaults(stored);

  $("aiFilter").checked = settings.aiFilter;
  $("aiFilter").addEventListener("change", (e) => save("aiFilter", e.target.checked));

  $("showScores").checked = settings.showScores;
  $("showScores").addEventListener("change", (e) => save("showScores", e.target.checked));

  for (const [value, { label }] of Object.entries(BYT_FILTER.STRICTNESS)) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    $("strictness").append(opt);
  }
  $("strictness").value = settings.strictness;
  $("strictness").addEventListener("change", (e) => save("strictness", e.target.value));

  $("filterMode").value = settings.filterMode;
  $("filterMode").addEventListener("change", (e) => save("filterMode", e.target.value));

  $("model").value = settings.model;
  $("model").addEventListener("change", async (e) => {
    await save("model", e.target.value.trim() || BYT.AI_DEFAULTS.model);
    showStatus();
  });

  $("clearCache").addEventListener("click", async () => {
    await browser.runtime.sendMessage({ type: "clearCache" });
    $("clearCache").textContent = "Done, reload YouTube";
  });

  for (const f of BYT.FEATURES) {
    const li = document.createElement("li");
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = settings[f.key];
    box.addEventListener("change", () => save(f.key, box.checked));
    const text = document.createElement("span");
    const name = document.createElement("strong");
    name.textContent = f.label;
    const hint = document.createElement("small");
    hint.textContent = f.hint;
    text.append(name, hint);
    label.append(box, text);
    li.append(label);
    list.append(li);
  }
});

showStatus();
