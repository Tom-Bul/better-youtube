/* global BYT_ACCOUNT, L, SCORE_VERSION, browser, cacheKey, correctionsMemo:writable, forget, libraryItems, log, memoryLoaded, musicByRule, musicChannel, musicShare, store, writeCache */
// Part of the background, loaded right after background.js (one file until
// 2026-12-26) and sharing what it has: store, log, memoryLoaded.
//
// A copy of everything worth keeping (scores, your marks, the library,
// what you watched, hidden channels) goes to
// Downloads/better-youtube/backup.json: twice a day, and a few minutes after
// you mark a video. Firefox wipes an add-on's storage when it's removed,
// and an add-on loaded as "temporary" is removed on every restart. The
// panel can load the file back ("importBackup").
//
// Each account has its own files, named after it (Tom, 2026-12-23):
// backup-<account>.json. The backup.json from before accounts isn't
// written any more once someone has signed in, and can still be restored.
const BACKUP_DIR = "better-youtube";
// Besides the main file there's a copy for each day of the week and one for
// each month, written over a week and a year later: 19 at most (Tom said yes,
// 2026-12-26). Before, every day left one more file for good. Those files, with
// a date in their name, are never touched.
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const backupFiles = (label, now, since) => {
  const who = label ? `-${label}` : "";
  const copy = (name, of) => `${BACKUP_DIR}/backups/${name}${who}-${of}.json`;
  const day = DAYS[now.getDay()];
  // The day's copy first, see makeBackup.
  return {
    main: [copy("backup", day), `${BACKUP_DIR}/backup${who}.json`],
    month: copy("backup", MONTHS[now.getMonth()]),
    newStart: [copy("backup-new-start", day), `${BACKUP_DIR}/backup-new-start${who}-${since}.json`],
  };
};
const BACKUP_EVERY_MS = 12 * 3600 * 1000;
const keepInBackup = (k) => k.startsWith(`s${SCORE_VERSION}:`) || k === "share" || k === "shareSent" || /^(lib|watch|fb|block|mk|go|ch\d+):/.test(k);
let installInfo = { temporary: false, reason: null };
if (browser.runtime.onInstalled) {
  browser.runtime.onInstalled.addListener((d) => {
    installInfo = { temporary: !!d.temporary, reason: d.reason, previousVersion: d.previousVersion || null };
    log({ type: "installed", version: browser.runtime.getManifest().version, ...installInfo });
    // Which browser and version, so a minimum version can be checked.
    if (browser.runtime.getBrowserInfo) {
      browser.runtime.getBrowserInfo().then((b) => log({ type: "browser", name: b.name, version: b.version, buildID: b.buildID })).catch(() => {});
    }
    store.set({ install: { ...installInfo, at: Date.now() } });
  });
}

// One at a time. Two at the same moment wrote to the same files, and one of
// Tom's two backup files was gone afterwards (2026-12-24): Firefox deletes
// the file a download was to replace when that download fails.
let backupTurn = Promise.resolve();
const SURE = "you asked, for this new library"; // it may replace the main file
function backup(reason = "scheduled") {
  const job = () =>
    makeBackup(reason).catch((e) => {
      log({ type: "error", kind: "backup", error: String((e && e.message) || e) });
      return { ok: false, error: String((e && e.message) || e) };
    });
  const answer = backupTurn.then(job);
  backupTurn = answer.then(() => forgetting); // the next one waits for it, you don't
  return answer;
}
let forgetting = Promise.resolve();
// Switching account restarts the background: let a running backup finish.
BYT_ACCOUNT.busy = () => backupTurn;

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const FILE_WAIT_MS = 60000;
// Saves one file and comes back only when it's there, whole.
async function saveFile(url, size, filename) {
  const id = await browser.downloads.download({ url, filename, conflictAction: "overwrite", saveAs: false });
  for (const until = Date.now() + FILE_WAIT_MS; ; await pause(100)) {
    const [file] = await browser.downloads.search({ id });
    if (!file) throw new Error(`${filename}: the browser lost track of it`);
    if (file.state === "interrupted") throw new Error(`${filename}: ${file.error || "stopped halfway"}`);
    if (file.state === "complete") {
      if (file.exists === false || (file.fileSize >= 0 && file.fileSize !== size)) throw new Error(`${filename}: not whole`);
      return;
    }
    if (Date.now() > until) throw new Error(`${filename}: took too long`);
  }
}

async function makeBackup(reason) {
  if (!browser.downloads || typeof URL.createObjectURL !== "function") return { ok: false, error: "no downloads" };
  const all = await store.get(null);
  const data = Object.fromEntries(Object.entries(all).filter(([k]) => keepInBackup(k)));
  const videos = Object.keys(data).filter((k) => k.startsWith(L.LIB)).length;
  const marks = Object.keys(data).filter((k) => k.startsWith("fb:")).length;
  if (!videos && !marks) {
    if (all.backupUnfinished) await store.remove("backupUnfinished");
    return { ok: false, error: "nothing to back up" };
  }
  // Never let a smaller library (after data was lost) overwrite a good
  // backup: then it goes to a separate file.
  // After a fresh start (storage was empty: the add-on was removed), the
  // main file is left alone until you restore it on the welcome page, or
  // press "Back up now" and once more when the panel says that this is a new
  // library. (Letting a new library take over once it grew big could still
  // bury a good backup that was never restored.)
  const { lastBackupVideos = 0, backupMainOk = false, monthCopy = null, newStart = null } = await store.get({ lastBackupVideos: 0, backupMainOk: false, monthCopy: null, newStart: null });
  const shrunk = reason !== SURE && (!backupMainOk || videos < lastBackupVideos * 0.5);
  const now = new Date();
  const who = await BYT_ACCOUNT.info();
  // Someone who never restored a backup or made theirs the main one has only
  // new-start files. So the one beside the main file is named after the day
  // that library's backups began: after a reinstall the next library gets a
  // file of its own, or a week later nothing would be left of the old one.
  const since = newStart || now.toISOString().slice(0, 10);
  const names = backupFiles(who.label, now, since);
  const files = shrunk ? names.newStart : names.main;
  // The month's copy is made once, by the first backup of the month, and then
  // left alone: the days' copies are all new within a week, so when a library
  // went wrong unnoticed, this is the one from before. After a reinstall
  // nobody knows if this month's is there already, so that one is left alone.
  const month = `${now.getFullYear()}-${now.getMonth() + 1}`;
  if (!shrunk && monthCopy && monthCopy !== month) files.push(names.month);
  const body = JSON.stringify({ app: "better-youtube", version: browser.runtime.getManifest().version, at: new Date().toISOString(), ...(who.signedIn ? { account: { key: who.key, label: who.label } } : {}), ...(shrunk ? { newStart: true } : {}), data });
  const blob = new Blob([body], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  // Replacing a file can lose the old one (see above), so they're replaced
  // one after the other, the second only when the first is there, whole: at
  // every moment one of them is good. Cut off halfway (the browser closed, a
  // new version was loaded), it's made again at the next start.
  // The file the last one stopped at may be gone or broken, so it's made
  // first, while the others are still good.
  const stoppedAt = files.indexOf(all.backupUnfinished && all.backupUnfinished.file);
  if (stoppedAt > 0) files.unshift(...files.splice(stoppedAt, 1));
  const saved = [];
  let writing = null;
  try {
    for (const filename of files) {
      writing = filename;
      await store.set({ backupUnfinished: { at: Date.now(), file: filename } });
      try {
        await saveFile(url, blob.size, filename);
      } catch (e) {
        log({ type: "error", kind: "backup", error: `${String(e.message || e)}, trying once more` });
        await pause(500);
        await saveFile(url, blob.size, filename);
      }
      saved.push(filename);
    }
    await store.set({ lastBackup: Date.now(), ...(shrunk ? { newStart: since } : { lastBackupVideos: videos, backupMainOk: true, monthCopy: month, newStart: null }) });
    await store.remove("backupUnfinished");
    log({ type: "backup", reason, videos, marks, bytes: blob.size, files });
    forgetting = forgetOld((id) => L.libKey(id) in data).catch((e) => log({ type: "error", kind: "forget", error: String((e && e.message) || e) }));
    return { ok: true, videos, marks, files, ...(shrunk ? { newStart: true } : {}) };
  } catch (e) {
    const error = String(e.message || e);
    log({ type: "error", kind: "backup", error, saved });
    // On a full disk this can fail too; the note from before the writing stays then.
    await store.set({ backupUnfinished: { at: Date.now(), failed: true, file: writing } }).catch(() => {});
    return { ok: false, error, saved };
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), FILE_WAIT_MS);
  }
}

// Old videos leave the library (which ones: L.oldVideos), and only right after
// a backup that has them: they can still be brought back from its files.
async function forgetOld(inBackup) {
  // Music known by its title or channel has no saved score.
  const items = (await libraryItems()).map((it) => (it.verdict ? it : { ...it, verdict: musicByRule(it) }));
  const old = keepMixed(items, L.oldVideos(items).filter((it) => inBackup(it.id)));
  if (old.length) await forget(old, "not seen for long");
}

// A channel with songs and junk: once its junk is forgotten only songs are
// left, and its next videos would be taken for music without asking Scout
// (musicChannel). So there everything but the songs stays.
function keepMixed(items, old) {
  const name = (it) => String(it.channel || "").trim().toLowerCase();
  const going = new Set(old.map((it) => it.id));
  const left = new Map();
  for (const it of items) if (!going.has(it.id)) musicShare(left, it.channel, it.verdict);
  return old.filter((it) => it.verdict.music || musicChannel(it.channel) || !musicChannel(it.channel, left.get(name(it))));
}

async function backupIfDue() {
  const { lastBackup = 0 } = await store.get({ lastBackup: 0 });
  if (Date.now() - lastBackup > BACKUP_EVERY_MS) await backup();
  else await finishBackup();
}
// One that was cut off is made again at once; one that failed (a full disk,
// for example) after ten minutes at the earliest.
async function finishBackup() {
  await backupTurn;
  const { backupUnfinished: cut = null } = await store.get({ backupUnfinished: null });
  if (cut && (!cut.failed || Date.now() - cut.at > 10 * 60000)) await backup("cut off before");
}
let markBackupTimer = null;
// Firefox stops the background soon after the last YouTube tab closes,
// and a plain timer dies with it. So the "backup due" time is saved, an
// alarm (which wakes the background) is set for it, and it's checked
// again whenever the background starts.
const MARK_BACKUP_DELAY_MS = 3 * 60000;
function backupSoon() {
  if (globalThis.BYT_REVIEW_TIMING) return; // tests
  const at = Date.now() + MARK_BACKUP_DELAY_MS;
  store.set({ backupDueAt: at });
  if (browser.alarms) browser.alarms.create("backup-marks", { when: at });
  clearTimeout(markBackupTimer);
  markBackupTimer = setTimeout(runDueBackup, MARK_BACKUP_DELAY_MS);
}
// The timer and the alarm come at the same moment: one after the other, so
// the second finds nothing due any more.
let dueTurn = Promise.resolve();
function runDueBackup() {
  return (dueTurn = dueTurn.then(dueBackup, dueBackup));
}
async function dueBackup() {
  const { backupDueAt = 0, backupUnfinished: cut = null } = await store.get({ backupDueAt: 0, backupUnfinished: null });
  if (!backupDueAt || Date.now() < backupDueAt - 1000) return;
  await store.set({ backupDueAt: 0, backupUnfinished: { at: Date.now(), ...(cut && cut.file ? { file: cut.file } : {}) } });
  await backup("your marks");
}
if (!globalThis.BYT_REVIEW_TIMING) {
  if (browser.alarms) {
    browser.alarms.create("backup-check", { periodInMinutes: 30 });
    browser.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === "backup-marks") runDueBackup().catch(() => {});
      if (alarm.name === "backup-check") backupIfDue().catch(() => {});
    });
  }
  // A backup that was due while the background was stopped runs now.
  setTimeout(() => runDueBackup().then(finishBackup).catch(() => {}), 5000);
  setTimeout(() => backupIfDue().catch(() => {}), 2 * 60000);
}

// Loads a backup file's contents back. Nothing you have now is lost: a
// saved score only replaces yours when the backup has your mark or Sage's
// check and yours doesn't; library and watch records are merged.
//
// After that the main backup file is this library's again. Not when the file
// was a "new-start" one, from a library that began after a reinstall: the
// main file may be the good one from before, and it was replaced within
// hours (The Tester, 2026-12-25). The welcome page tells you about it.
//
// A backup made by another account isn't mixed in without asking: the
// first answer is { otherAccount: true, from, to }, and the welcome page
// sends it again with sure: true. Backups from before accounts are the
// first account's (the owner's).
async function importBackup(file, sure) {
  const data = file && file.app === "better-youtube" && file.data;
  if (!data || typeof data !== "object") {
    log({ type: "backup-restore-refused", app: file && file.app });
    return { ok: false, error: "not a Sprout backup" };
  }
  const who = await BYT_ACCOUNT.info();
  const from = file.account || null;
  if (!sure && who.signedIn && (from ? from.key !== who.key : !who.owner)) {
    return { ok: false, otherAccount: true, from: from ? from.label : "", to: who.label };
  }
  if (from && !who.signedIn) await BYT_ACCOUNT.claim(from);
  log({ type: "backup-restore-start", records: Object.keys(data).length, savedAt: file.savedAt || file.at || null });
  try {
    return await importBackupData(data, !!file.newStart);
  } catch (e) {
    log({ type: "bug", where: "restore", message: String(e.message || e).slice(0, 300), stack: String(e.stack || "").slice(0, 600) });
    return { ok: false, error: String(e.message || e) };
  }
}

async function importBackupData(data, newStart) {
  await memoryLoaded;
  const all = await store.get(null);
  const out = {};
  const scores = {};
  // Per kind of record: in the file, restored (was missing or worse here),
  // already here (kept as it is, or merged without losing anything).
  const kindOf = (k) =>
    /^s\d+:/.test(k) ? "scores" : k.startsWith(L.LIB) ? "videos" : k.startsWith(L.WATCH) ? "watched" : k.startsWith("fb:") ? "marks" : "other";
  const counts = {};
  const count = (k, what) => {
    const c = (counts[kindOf(k)] ||= { inFile: 0, restored: 0, alreadyHere: 0 });
    c.inFile++;
    if (what) c[what]++;
  };
  for (const [k, v] of Object.entries(data)) {
    if (!keepInBackup(k) && !/^s\d+:/.test(k)) continue;
    // What was shared goes with the backup's own place on the list, not
    // with one joined since.
    if (k === "shareSent" && all.share) continue;
    const m = k.match(/^s\d+:(.+)$/);
    if (m) {
      const cur = all[cacheKey(m[1])];
      const better = v && (v.user || v.refined) && !(cur && (cur.user || (cur.refined && !v.user)));
      if (!cur || better) {
        scores[m[1]] = v;
        count(k, "restored");
      } else count(k, "alreadyHere");
    } else if (k.startsWith(L.LIB) && all[k]) {
      const a = all[k];
      out[k] = {
        ...v,
        ...a,
        firstSeen: Math.min(a.firstSeen || Infinity, v.firstSeen || Infinity),
        seenCount: Math.max(a.seenCount || 0, v.seenCount || 0),
      };
      count(k, "alreadyHere");
    } else if (k.startsWith(L.WATCH) && all[k]) {
      const a = all[k];
      out[k] = { ...v, ...a, maxPos: Math.max(a.maxPos || 0, v.maxPos || 0), opens: Math.max(a.opens || 0, v.opens || 0), done: !!(a.done || v.done) };
      count(k, "alreadyHere");
    } else if (!all[k]) {
      out[k] = v;
      count(k, "restored");
    } else count(k, "alreadyHere");
  }
  if (!newStart) out.backupMainOk = true; // restored: the main backup file may be updated again
  await store.set(out);
  if (Object.keys(scores).length) await writeCache(scores);
  correctionsMemo = null;
  const { backupMainOk = false } = await store.get({ backupMainOk: false });
  const restored = {
    ok: true,
    counts,
    ...(newStart && !backupMainOk ? { newStart: true } : {}),
    // Older fields, as the welcome page read them before.
    scores: Object.keys(scores).length,
    records: Object.keys(out).filter((k) => k !== "backupMainOk").length,
  };
  log({ type: "backup-restored", counts });
  return restored;
}
