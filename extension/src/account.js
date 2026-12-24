/* global browser */
// Each YouTube account has its own Sprout: library, goals, marks, watch
// data, scores, sharing and log. Loaded first in the background, on
// YouTube and in Sprout's own pages.
//
// Where the data is (storage.local):
//   - The first account that signs in is the owner. Its records keep the
//     plain names they always had ("lib:<id>"), so nothing was moved when
//     accounts came (0.34.0).
//   - Every other account's records are "@<account>|lib:<id>", and what's
//     watched signed out is "@guest|…". A space is that part: "" for the
//     owner, "guest", or the account.
//   - "account" says who's who: { owner, active, at, names, seen }.
//     Accounts are kept as a short hash, never as Google's own number.
//
// Which account: YouTube's page says it (readPage). The page loaded last
// decides. One run of the background belongs to one account for as long as
// it lives: on a switch it restarts, and whatever it was still doing ends
// up with the account it was started for.
(function (root) {
  const RECORD = "account";
  const GUEST = "guest";
  // For the browser, not for one person.
  const SHARED = new Set([RECORD, "pageFetches", "install"]);

  // ---------- Pure parts (tested in test/account.test.js) ----------
  const prefix = (space) => (space ? `@${space}|` : "");
  const toKey = (k, space) => (SHARED.has(k) ? k : prefix(space) + k);
  // The key as this space knows it, or null when it's another account's.
  function fromKey(k, space) {
    if (SHARED.has(k)) return k;
    if (!space) return k.startsWith("@") ? null : k;
    return k.startsWith(prefix(space)) ? k.slice(prefix(space).length) : null;
  }
  const only = (o, space) => {
    const out = {};
    for (const k in o) {
      const mine = fromKey(k, space);
      if (mine !== null) out[mine] = o[k];
    }
    return out;
  };
  const named = (o, space) => Object.fromEntries(Object.entries(o).map(([k, v]) => [toKey(k, space), v]));

  // storage.local as one space sees it. space: a promise.
  function storeFor(raw, space) {
    return {
      async get(q = null) {
        const s = await space;
        if (typeof q === "string") q = [q];
        return only(await raw.get(q === null ? null : Array.isArray(q) ? q.map((k) => toKey(k, s)) : named(q, s)), s);
      },
      async set(o) {
        const s = await space;
        return raw.set(named(o, s));
      },
      async remove(keys) {
        const s = await space;
        return raw.remove([].concat(keys).map((k) => toKey(k, s)));
      },
    };
  }

  // key: the account's hash, or null when signed out. Until someone has
  // signed in, there's just one library, as before.
  function spaceOf(record, key) {
    if (key === null) return record.owner ? GUEST : "";
    return !record.owner || key === record.owner ? "" : key;
  }

  // A page says who's signed in on it. at: when that page was loaded.
  // Returns what to do and the record to save (null: nothing changed).
  function arrive(record, key, at) {
    const space = spaceOf(record, key);
    const active = record.active || "";
    if (space !== active && at < (record.at || 0)) return { stale: true, record: null };
    const next = { ...record, active: space, at: Math.max(at, record.at || 0) };
    let first = null;
    if (key && !record.owner) {
      next.owner = key;
      first = "owner";
    } else if (key && space && !(record.seen || []).includes(space)) {
      next.seen = [...(record.seen || []), space];
      first = "new";
    }
    const changed = space !== active || !!first;
    return { space, first, restart: space !== active, record: changed ? next : null };
  }

  // Google's own number for the person: YouTube writes "<person>||", or
  // "<channel>||<person>" on one of their other channels. A channel isn't
  // someone else, so it's the person that counts.
  function personOf(syncId) {
    const [a, b] = String(syncId || "").split("||");
    return b || a || "";
  }
  // From the page's settings: a person, null (signed out) or undefined (it
  // doesn't say).
  function identity(loggedIn, syncId) {
    if (loggedIn === false) return null;
    if (loggedIn !== true) return undefined;
    return personOf(syncId) || undefined;
  }

  // What the account is called, in the panel and in backup file names.
  const slug = (name) =>
    String(name || "")
      .normalize("NFC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40);
  function labelOf(record, space) {
    if (!record.owner) return ""; // nobody has signed in yet
    const names = record.names || {};
    const name = slug(names[space]);
    // Two accounts can have the same name, and one's backup must never go
    // over the other's: the first account has the plain name, another one
    // adds its number when it's the same (or the first has no name yet).
    const twin = space && (!slug(names[""]) || Object.keys(names).some((s) => s !== space && slug(names[s]) === name));
    if (name) return twin ? `${name}-${space.slice(0, 6)}` : name;
    return space === GUEST ? "signed-out" : `account-${(space || record.owner).slice(0, 6)}`;
  }
  const keyOf = (record, space) => (space === GUEST ? GUEST : space || record.owner || null);

  // Plain arithmetic (cyrb53, twice): in Firefox a content script may not
  // read what crypto.subtle gives it.
  function hash(person) {
    const part = (seed) => {
      let a = 0xdeadbeef ^ seed;
      let b = 0x41c6ce57 ^ seed;
      for (const c of `sprout:${person}`) {
        a = Math.imul(a ^ c.charCodeAt(0), 2654435761);
        b = Math.imul(b ^ c.charCodeAt(0), 1597334677);
      }
      a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
      b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
      return (b >>> 0).toString(16).padStart(8, "0");
    };
    return part(1) + part(2);
  }

  const api = { RECORD, GUEST, storeFor, only, spaceOf, arrive, personOf, identity, slug, labelOf, keyOf, hash };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
    return;
  }
  root.BYT_ACCOUNT = api;
  const raw = browser.storage.local;
  const readRecord = async () => (await raw.get({ [RECORD]: {} }))[RECORD] || {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const onYouTube = typeof location !== "undefined" && /(^|\.)youtube\.com$/.test(location.hostname);
  if (onYouTube) return youtubePage();

  // ---------- Background and Sprout's own pages ----------
  const bound = readRecord().then((r) => r.active || "");
  api.bound = bound;
  api.send = (msg) => browser.runtime.sendMessage(msg);
  api.store = storeFor(raw, bound);
  let space = null;
  bound.then((s) => (space = s));
  // Changes to storage.local as this account sees them.
  api.onChanged = (f) => {
    if (!browser.storage.onChanged) return false;
    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (space !== null) f(only(changes, space));
      else bound.then((s) => f(only(changes, s)));
    });
    return true;
  };
  api.info = async () => {
    const [record, s] = [await readRecord(), await bound];
    return { key: keyOf(record, s), label: labelOf(record, s), name: (record.names || {})[s] || "", owner: !s, guest: s === GUEST, signedIn: !!record.owner };
  };
  // byHand: typed in the panel. YouTube's own name only fills a gap, so a
  // backup file's name doesn't change by itself.
  api.setName = (name, byHand) =>
    inTurn(async () => {
      const s = await bound;
      const record = await readRecord();
      const names = { ...(record.names || {}) };
      if (!record.owner || s === GUEST || (names[s] && !byHand) || (!slug(name) && !byHand)) return;
      names[s] = String(name || "").trim().slice(0, 40);
      await raw.set({ [RECORD]: { ...record, names } });
    });

  // A backup restored before anyone has signed in (after a reinstall): the
  // library is that account's, not that of whoever signs in first.
  api.claim = ({ key, label }) =>
    inTurn(async () => {
      const record = await readRecord();
      if (record.owner || !/^[0-9a-f]{16}$/.test(key || "")) return;
      const names = /^account-/.test(label || "") ? {} : { "": String(label || "").slice(0, 40) };
      await raw.set({ [RECORD]: { ...record, owner: key, active: "", names } });
    });

  let turn = Promise.resolve();
  function inTurn(job) {
    return (turn = turn.then(job, job));
  }

  // ---------- Background: who asks, and switching ----------
  const handlers = [];
  let restarting = false;
  // Every message goes through here: a YouTube page says which account it
  // belongs to (inSpace), and gets nothing from another one.
  api.listen = (handler) => {
    handlers.push(handler);
    if (handlers.length > 1) return;
    browser.runtime.onMessage.addListener((msg, sender) => {
      if (!msg) return undefined;
      if (msg.type === "account") return arrived(msg);
      const run = () => {
        const answers = handlers.map((h) => h(msg, sender));
        return answers.find((a) => a !== undefined);
      };
      if (msg.inSpace === undefined) return run();
      return bound.then((s) => (msg.inSpace === s ? run() : { switching: true }));
    });
  };

  const arrived = (msg) =>
    inTurn(async () => {
      const mine = await bound;
      const record = await readRecord();
      // From the future: the computer's clock was put back. Without this,
      // every page would count as an old one until that time comes.
      if (record.at > Date.now()) record.at = 0;
      const step = arrive(record, msg.key, msg.at);
      if (step.stale) return { stale: true };
      if (step.record) await raw.set({ [RECORD]: step.record });
      if (step.space !== mine) {
        restart();
        return { switching: true, first: step.first };
      }
      const known = step.first === "owner" ? Object.keys(await raw.get(null)).some((k) => k.startsWith("lib:")) : false;
      return { ok: true, first: step.first, hadLibrary: known };
    });

  function restart() {
    if (restarting) return;
    restarting = true;
    // A moment for what's being written, and for the answer to get out.
    // A backup being saved may finish first (background.js).
    const go = () => (root.BYT_RESTART ? root.BYT_RESTART() : location.reload());
    setTimeout(() => Promise.race([Promise.resolve(api.busy && api.busy()), sleep(4000)]).then(go, go), 250);
  }

  // ---------- On YouTube ----------
  function youtubePage() {
    // Not performance.timeOrigin: its clock can stand still while the
    // computer sleeps, by a different amount in each of Firefox's processes.
    const loadedAt = Math.round(Date.now() - performance.now());
    let key; // hash, null (signed out) or undefined (the page doesn't say)
    let mine = null; // our space, once known
    let quiet = false; // someone else is signed in by now
    const never = new Promise(() => {});

    // YouTube's settings object, or the script that fills it.
    function readPage() {
      try {
        const cfg = window.wrappedJSObject && window.wrappedJSObject.ytcfg;
        if (cfg && typeof cfg.get === "function") {
          const who = identity(cfg.get("LOGGED_IN"), cfg.get("DATASYNC_ID"));
          if (who !== undefined) return who;
        }
      } catch (e) {
        // not readable: the script's text then
      }
      for (const s of document.scripts) {
        const text = s.textContent;
        const logged = text.length < 5e6 && text.match(/"LOGGED_IN"\s*:\s*(true|false)/);
        if (!logged) continue;
        const sync = text.match(/"DATASYNC_ID"\s*:\s*"([^"]*)"/);
        const who = identity(logged[1] === "true", sync && sync[1]);
        if (who !== undefined) return who;
      }
      return undefined;
    }
    async function whoIsIt() {
      let after = 0;
      for (;;) {
        const who = readPage();
        if (who !== undefined) return who === null ? null : hash(who);
        // Nothing a second after the page is there: YouTube doesn't say.
        if (document.readyState !== "loading" && (after += 40) > 1000) return undefined;
        await sleep(40);
      }
    }

    // Makes sure the background works for this page's account.
    async function enter() {
      for (let i = 0; i < 60; i++) {
        const record = await readRecord();
        const active = record.active || "";
        if (key === undefined) {
          // The page doesn't say whose it is: it goes with who's signed in
          // when it opens. After a switch it's an old page like any other,
          // so what's on it never follows into the next account.
          if (mine !== null && mine !== active) return goQuiet();
          return (mine = active);
        }
        const space = spaceOf(record, key);
        if (record.owner && space === active) return (mine = space);
        let a = null;
        try {
          a = await browser.runtime.sendMessage({ type: "account", key, at: loadedAt });
        } catch (e) {
          a = null; // it's just restarting
        }
        if (a && a.stale) return goQuiet();
        if (a && a.first) greet(a);
        if (a && a.ok) return (mine = spaceOf(await readRecord(), key));
        await sleep(150);
      }
      return goQuiet();
    }
    const ready = whoIsIt().then((k) => {
      key = k;
      return enter();
    });

    function goQuiet() {
      quiet = true;
      return never;
    }
    const say = (text) => root.BYT_UI && root.BYT_UI.toast && root.BYT_UI.toast(text);
    // A click on a badge deserves an answer, even here.
    function unheard(msg) {
      if (msg.type === "adjust") say("Not saved: another YouTube account is signed in now. Reload this page to go on.");
      return never;
    }
    function greet({ first, hadLibrary }) {
      if (first === "new") say("A new account for Sprout: it starts with its own, empty library.");
      else if (hadLibrary) say("Your Sprout library now belongs to this YouTube account.");
    }

    // Like browser.runtime.sendMessage, for this page's account only. A
    // page of an account that's no longer signed in never gets an answer.
    async function send(msg) {
      if (mine === null) await ready;
      for (let i = 0; !quiet && i < 40; i++) {
        let answer;
        try {
          answer = await browser.runtime.sendMessage({ ...msg, inSpace: mine });
        } catch (e) {
          // The background is just restarting for this account: once more,
          // for 3 seconds. After that it's the caller's business.
          if (i > 20 || !browser.runtime.id) throw e;
          await sleep(150);
          continue;
        }
        if (answer === undefined || !answer.switching) return answer;
        const record = await readRecord();
        if ((record.active || "") !== mine) await enter();
        else await sleep(150);
      }
      return unheard(msg);
    }
    api.send = (msg) => {
      // Straight away when we can: a page that's closing has no later.
      return quiet ? unheard(msg) : send(msg);
    };
    api.read = async (keys) => {
      if (mine === null) await ready;
      return quiet ? never : storeFor(raw, mine).get(keys);
    };
    api.changes = (changes) => (mine === null || quiet ? {} : only(changes, mine));
    api.isQuiet = () => quiet;
    api.isGuest = () => mine === GUEST;

    // Back on a page from before a switch (another tab, or the back
    // button): it's reloaded as the account that's signed in now, except
    // while it plays a video, which is left alone.
    async function recheck(e) {
      if (document.hidden || mine === null) return;
      if ((((await readRecord()).active || "") === mine) && !quiet) return;
      quiet = true;
      const video = document.querySelector("video");
      if ((!video || video.paused) || (e && e.persisted)) location.reload();
    }
    document.addEventListener("visibilitychange", recheck);
    window.addEventListener("pageshow", (e) => e.persisted && recheck(e));

    // The account's name shows in YouTube's own menu: it's used for the
    // panel and the backup file's name.
    document.addEventListener(
      "click",
      (e) => {
        if (!key || !e.target.closest || !e.target.closest("#avatar-btn")) return;
        setTimeout(() => {
          const el = document.querySelector("ytd-active-account-header-renderer #account-name");
          const name = el && el.textContent.trim();
          if (name) send({ type: "accountName", name }).catch(() => {});
        }, 1500);
      },
      true
    );
    return undefined;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
