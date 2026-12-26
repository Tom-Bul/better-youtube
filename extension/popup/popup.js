/* global BYT, BYT_FILTER, browser */
const $ = (id) => document.getElementById(id);

function save(key, value) {
  return browser.storage.sync.set({ [key]: value });
}

// Short names and plain explanations for the strictness levels. The
// thresholds themselves live in filter.js.
const STRICTNESS_TEXT = {
  lenient: { name: "Relaxed", hint: () => "Only clear junk goes: rage-bait, drama, clickbait, pranks." },
  balanced: { name: "Balanced", hint: () => "Junk goes, and so do low-effort fun and news. Good ones stay." },
  strict: { name: "Growth only", hint: () => "Only learn, make and think stay. Fun and news are filtered too. Music has its own switch on YouTube, next to the search bar." },
};
const MODE_HINT = {
  hide: "Gone from the page. Click the counter in the corner to peek at them.",
  blur: "Blurred with the reason shown. Click one to see it anyway.",
};

// Setup commands differ on Windows (PowerShell) and the Mac (Terminal).
const WINDOWS = /Win/i.test(navigator.platform || navigator.userAgent);
const SHELL = WINDOWS ? "PowerShell" : "Terminal";
const PROBLEMS = {
  offline: () => ({
    text: "Ollama isn't running, so only the fast rules are filtering. Open the Ollama app and Sprout picks it up by itself.",
  }),
  ollama: () => ({ text: "Ollama answered with an error. Quit and reopen the Ollama app." }),
  memory: () => ({
    text: "Scout doesn't fit in this computer's free memory right now, so only the fast rules are filtering. Close some apps or tabs, then reload YouTube.",
  }),
  failing: (s) => ({
    text: `Scout's last answer was an error, so only the fast rules are filtering. Quit and reopen the Ollama app, then reload YouTube. (${s.detail})`,
  }),
  origin: () => ({
    text: `Ollama is blocking the extension. Paste this in ${SHELL}, then quit Ollama${WINDOWS ? " from the taskbar" : ""} and open it again:`,
    command: WINDOWS ? 'setx OLLAMA_ORIGINS "moz-extension://*"' : 'launchctl setenv OLLAMA_ORIGINS "moz-extension://*"',
  }),
  model: (s) => ({
    text: `The AI model isn't downloaded yet. Paste this in ${SHELL} (about a 4 GB download):`,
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
      setStatus("ok", "Scout is sorting videos, on this computer");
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

// The chosen option's background slides over with a soft spring and
// stretches the way it travels (the same feel as the music switch).
function slideThumb(container, animate) {
  let thumb = container.querySelector(":scope > .thumb");
  if (!thumb) {
    thumb = document.createElement("span");
    thumb.className = "thumb";
    thumb.setAttribute("aria-hidden", "true");
    container.prepend(thumb);
  }
  const on = container.querySelector(":scope > .on");
  if (!on) return;
  const from = parseFloat(thumb.dataset.x);
  thumb.classList.toggle("still", !animate);
  if (animate && from !== on.offsetLeft) {
    thumb.dataset.dir = on.offsetLeft > from ? "right" : "left";
    thumb.classList.remove("moving");
    void thumb.offsetWidth;
    thumb.classList.add("moving");
  }
  thumb.dataset.x = String(on.offsetLeft);
  thumb.style.transform = `translateX(${on.offsetLeft}px)`;
  thumb.style.width = `${on.offsetWidth}px`;
  thumb.style.top = `${on.offsetTop}px`;
  thumb.style.height = `${on.offsetHeight}px`;
}

function segmented(container, value, onPick) {
  const buttons = [...container.querySelectorAll("button")];
  const select = (v, animate) => {
    for (const b of buttons) {
      const on = b.dataset.value === v;
      b.setAttribute("aria-checked", String(on));
      b.classList.toggle("on", on);
    }
    slideThumb(container, animate);
  };
  select(value);
  for (const b of buttons) {
    b.addEventListener("click", () => {
      select(b.dataset.value, true);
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

  $("swapFiltered").checked = settings.swapFiltered;
  $("swapFiltered").addEventListener("change", (e) => save("swapFiltered", e.target.checked));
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
  // Open in a tab, the panel can be older than a switch flipped elsewhere: the
  // Sprout logo, or "Skip Sage" on the setup page.
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    for (const key of ["aiFilter", "myHome", "swapFiltered", "showScores", "reviewOn"]) {
      if (!changes[key]) continue;
      const on = BYT.withDefaults({ [key]: changes[key].newValue })[key] !== false;
      if ($(key).checked === on) continue;
      $(key).checked = on;
      settings[key] = on;
      if (key === "aiFilter") {
        syncFilterSection();
        showStatus(settings);
      } else if (key === "reviewOn") showReview();
    }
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

  // A library that's new since a reinstall gets files of its own at first, and
  // replaces the main one only on a second click.
  let newLibrary = false;
  $("backupNow").addEventListener("click", async () => {
    $("backupNow").disabled = true;
    $("backupNow").textContent = "Backing up…";
    let r = null;
    try {
      r = await browser.runtime.sendMessage({ type: "backup", sure: newLibrary });
    } catch (e) {
      r = null;
    }
    $("backupNow").disabled = false;
    $("backupNow").textContent = r && r.ok ? "Backed up" : "Didn't work";
    newLibrary = !!(r && r.newStart);
    if (newLibrary) $("backupNow").textContent = "Make it the main one";
    $("backupInfo").textContent = sayBackup(r);
  });

  $("accountName").addEventListener("change", async () => {
    showAccount(await browser.runtime.sendMessage({ type: "accountName", name: $("accountName").value, byHand: true }).catch(() => null));
  });
  browser.runtime.sendMessage({ type: "accountInfo" }).then(showAccount).catch(() => {});

  showStatus(settings);
  showReview();
  showInstall();
  showShare();
});

// ---------- Which account ----------
// Hidden until someone has signed in to YouTube with Sprout on.
function showAccount(who) {
  if (!who || !who.signedIn) return;
  $("accountRow").hidden = false;
  $("accountName").value = who.guest ? "" : who.name;
  $("accountName").placeholder = who.label;
  $("accountName").disabled = who.guest;
  $("accountInfo").textContent = who.guest
    ? "Nobody is signed in to YouTube. Sign in to see your library."
    : `Each YouTube account has its own library. This one's backup files have "${who.label}" in their name.`;
}

// ---------- Sharing ----------
// Hidden until the shared list exists. Joining lets you see everyone's
// videos. Turning sharing on asks Firefox for permission straight from the
// click, and joins too if that's still needed.
const SHARE_ERRORS = {
  "wrong code": "That join code didn't work. Check it and try again.",
  offline: "Couldn't reach the shared list. It'll try again when you're online.",
  "no permission": "Sharing needs your OK in Firefox's prompt. Turn the switch on again to see it.",
  "not joined": "Type the join code first.",
  removed: "This Sprout was taken off the shared list, so it can't see or share videos there.",
  "code used up": "This join code is already in use on 5 Sprouts. Ask for a new one.",
  "enough for today": "You've shared as much as fits in one day. The rest goes out tomorrow.",
  busy: "The shared list is taking a break. It'll try again on its own.",
  "slow down": "Too many tries at once. Wait a few minutes and try again.",
  "permission taken back": "Sharing has stopped: Firefox needs your OK again. That happens after an update too. Turn the switch on to go on sharing.",
};
const sayShareError = (code) => SHARE_ERRORS[code] || "Something went wrong with sharing. It'll try again on its own.";
let shareJoined = false;

async function showShare() {
  let st = null;
  try {
    st = await browser.runtime.sendMessage({ type: "shareStatus" });
  } catch (e) {
    st = null;
  }
  const section = $("shareSection");
  section.hidden = !(st && st.available);
  if (section.hidden) return;
  shareJoined = !!st.joined;
  $("shareOn").checked = !!st.on;
  $("shareCodeRow").hidden = shareJoined;
  $("shareDelete").hidden = !st.joined;
  const people = st.people > 1 ? ` ${st.people} Sprouts share so far.` : "";
  let line = "";
  if (st.error) line = sayShareError(st.error);
  else if (st.on) {
    const parts = [`${st.sent} shared`];
    if (st.waiting) parts.push(`${st.waiting} waiting`);
    if (st.checking) parts.push(`${st.checking} getting a fair score first`);
    const next = st.nextAt ? ` Next round around ${clockTime(st.nextAt)}.` : "";
    line = `${parts.join(", ")}.${next}${st.lastSent ? ` Last sent ${ago(st.lastSent)}.` : ""}${people}`;
  } else if (st.joined) line = `Sharing is off. You can still see everyone's videos on your Sprout page.${people}`;
  $("shareStatus").textContent = line;
}

// Kept up to date while the panel is open.
BYT_ACCOUNT.onChanged((changes) => {
  if (changes.share) showShare();
});

async function showSharePreview() {
  let r = null;
  try {
    r = await browser.runtime.sendMessage({ type: "sharePreview" });
  } catch (e) {
    r = null;
  }
  const list = $("sharePreviewList");
  list.textContent = "";
  if (!r || !r.total) {
    $("sharePreviewNote").textContent = "Nothing yet. Good videos show up here once your AI has scored a few.";
    return;
  }
  $("sharePreviewNote").textContent = `${r.total} videos, about like this:`;
  for (const v of r.examples || []) {
    const li = document.createElement("li");
    const t = document.createElement("span");
    t.textContent = v.title;
    t.title = `${v.title}${v.channel ? ` · ${v.channel}` : ""}`;
    const sc = document.createElement("span");
    sc.textContent = [{ light: "fun" }[v.kind] || v.kind, v.score].filter((x) => x != null && x !== "").join(" · ");
    li.append(t, sc);
    list.append(li);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  $("sharePreview").addEventListener("toggle", (e) => {
    if (e.target.open) showSharePreview();
  });
  $("shareOn").addEventListener("change", (e) => {
    const box = e.target;
    if (!box.checked) {
      browser.runtime.sendMessage({ type: "shareSet", on: false }).finally(showShare);
      return;
    }
    const code = $("shareCode").value.trim();
    if (!shareJoined && !code) {
      box.checked = false;
      $("shareCodeRow").hidden = false;
      $("shareStatus").textContent = SHARE_ERRORS["not joined"];
      $("shareCode").focus();
      return;
    }
    // Firefox may close this panel to show its prompt, so the background
    // gets the code first and finishes the job if we're gone.
    browser.runtime.sendMessage({ type: "shareSet", on: true, code, waitForPermission: true }).catch(() => {});
    // Ask right away, inside the click, or Firefox won't show the prompt.
    browser.permissions
      .request({ data_collection: ["websiteContent", "browsingActivity"] })
      .catch(() => false)
      .then(async (ok) => {
        if (!ok) {
          box.checked = false;
          $("shareStatus").textContent = SHARE_ERRORS["no permission"];
          return;
        }
        $("shareStatus").textContent = "Joining…";
        let r = null;
        try {
          r = await browser.runtime.sendMessage({ type: "shareSet", on: true, code });
        } catch (err) {
          r = { ok: false, error: "offline" };
        }
        if (!r || !r.ok) {
          box.checked = false;
          $("shareStatus").textContent = sayShareError(r && r.error);
          return;
        }
        $("shareCode").value = "";
        showShare();
      });
  });
  $("shareJoin").addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = $("shareCode").value.trim();
    if (!code) {
      $("shareStatus").textContent = SHARE_ERRORS["not joined"];
      return;
    }
    $("shareStatus").textContent = "Joining…";
    const r = await browser.runtime.sendMessage({ type: "shareJoin", code }).catch(() => ({ ok: false, error: "offline" }));
    if (!r || !r.ok) {
      $("shareStatus").textContent = sayShareError(r && r.error);
      return;
    }
    $("shareCode").value = "";
    showShare();
  });
  $("shareDelete").addEventListener("click", async () => {
    const b = $("shareDelete");
    if (b.dataset.sure !== "1") {
      b.dataset.sure = "1";
      b.textContent = "Click again to delete it all";
      setTimeout(() => {
        b.dataset.sure = "";
        b.textContent = "Delete what I shared and leave";
      }, 4000);
      return;
    }
    b.disabled = true;
    b.textContent = "Deleting…";
    let r = null;
    try {
      r = await browser.runtime.sendMessage({ type: "shareDelete" });
    } catch (e) {
      r = null;
    }
    b.disabled = false;
    b.dataset.sure = "";
    b.textContent = "Delete what I shared and leave";
    if (r && r.ok === false) $("shareStatus").textContent = sayShareError(r.error);
    else showShare();
  });
});

function sayBackup(r) {
  if (r && r.newStart) return `Saved as a new library: ${r.videos} ${r.videos === 1 ? "video" : "videos"}. Did you have more before? Then restore that backup first, below. If this is all of it, click once more.`;
  if (r && r.ok) return `Just now: ${r.videos} videos and ${r.marks} of your marks.`;
  if (r && r.error === "nothing to back up") return "There's nothing to back up yet.";
  if (r && r.switching) return "Sprout was just changing accounts. Try again in a moment.";
  // One of the files can be there when another isn't.
  const saved = (r && r.saved) || [];
  const main = saved.some((f) => !f.includes("/backups/"));
  const copy = saved.some((f) => f.includes("/backups/"));
  if (main && copy) return "Your backup is saved. Only this month's extra copy didn't work: Sprout tries again by itself.";
  if (main) return "Only half worked: the main file is saved, but today's copy in Downloads/better-youtube/backups isn't. Try again in a moment.";
  if (copy) return "Only half worked: today's copy is in Downloads/better-youtube/backups, but the main file couldn't be saved. Try again in a moment.";
  return "The backup didn't work, so nothing new was saved. Check that your disk isn't full, then try again.";
}

// When the backup last ran, and a warning if this copy is temporary.
async function showInstall() {
  let info = null;
  try {
    info = await browser.runtime.sendMessage({ type: "install" });
  } catch (e) {
    info = null;
  }
  if (!info) return;
  $("temporary").hidden = !info.temporary;
  if (info.videos) {
    const n = (x) => x.toLocaleString("en");
    $("libraryInfo").textContent = `${n(info.videos)} ${info.videos === 1 ? "video" : "videos"}. What you opened, marked or that has a 6 or more always stays. Junk and news go after 30 days without being shown, fun and music after 90.${info.forgotten ? ` ${n(info.forgotten)} forgotten so far, their scores stay.` : ""}`;
  }
  const last = info.lastBackup ? `Last saved ${ago(info.lastBackup)} to Downloads/better-youtube.` : "";
  if (info.backupFailed) $("backupInfo").textContent = `The last backup didn't work. Click "Back up now" to try again. ${last}`.trim();
  else if (last) $("backupInfo").textContent = last;
}
const clockTime = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
function ago(t) {
  const min = Math.round((Date.now() - t) / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(t).toLocaleDateString();
}

let reviewLook = null;
async function showReview() {
  const line = $("reviewStatus");
  const cmd = $("reviewCommand");
  let r = null;
  try {
    r = await browser.runtime.sendMessage({ type: "reviewStatus" });
  } catch (e) {
    r = null;
  }
  cmd.hidden = !r || !r.on || r.installed || !!r.problem;
  // Look again while the panel is open, sooner while it's missing: it may be
  // downloading right now.
  clearTimeout(reviewLook);
  reviewLook = setTimeout(showReview, cmd.hidden ? 10000 : 5000);
  if (!r) {
    line.textContent = "";
    return;
  }
  if (!r.on) {
    line.textContent = "Off. Only Scout sorts videos.";
    return;
  }
  if (!r.installed && r.problem) {
    line.textContent = "Can't reach Ollama right now, so Sage can't start. Is Ollama running?";
    return;
  }
  if (!r.installed) {
    line.textContent = r.tooBig
      ? `Ollama has ${r.tooBig}, but that download is too heavy to run beside your browser. Sage needs the lighter one, about 6 GB. Paste this in ${SHELL}, and it's done when it says "success":`
      : `Ollama doesn't have Sage yet. It's optional: a 6 GB download, for computers with 16 GB of memory or more. Paste this in ${SHELL}, and it's done when it says "success". If you did that before, it probably stopped halfway: the same line finishes it.`;
    $("reviewCode").textContent = `ollama pull ${r.model}`;
    return;
  }
  if (r.noRoom) {
    line.textContent = "Sage doesn't fit in this computer's free memory, so it's resting and tries again in half an hour. If this keeps happening, turn it off: Scout is enough.";
    return;
  }
  const parts = [`${r.done} checked by Sage`];
  if (r.left) parts.push(`${r.left} to go`);
  parts.push(r.running ? "working now" : r.left ? "waits until Scout is idle" : r.scoutFailed ? "nothing to do until Scout works again (see the top)" : "all caught up");
  line.textContent = parts.join(" · ");
}
