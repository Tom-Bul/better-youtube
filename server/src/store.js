import { DurableObject } from "cloudflare:workers";
import { THINK_GOALS } from "./check.js";

// The database. `scores` has one row per video and Sprout; `videos` has the
// one answer everybody sees for each video, worked out from those rows.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS sprouts (id TEXT PRIMARY KEY, joined INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS scores (
  id TEXT NOT NULL, sprout TEXT NOT NULL,
  title TEXT NOT NULL, channel TEXT NOT NULL, seconds INTEGER, uploaded INTEGER,
  score INTEGER NOT NULL, kind TEXT NOT NULL, quality TEXT, goal TEXT, themes TEXT NOT NULL,
  model TEXT NOT NULL, level INTEGER NOT NULL, rules INTEGER NOT NULL,
  PRIMARY KEY (id, sprout)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS scores_by_sprout ON scores (sprout, id);
CREATE TABLE IF NOT EXISTS videos (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL, channel TEXT NOT NULL, seconds INTEGER, uploaded INTEGER,
  score INTEGER NOT NULL, kind TEXT NOT NULL, quality TEXT, goal TEXT, themes TEXT NOT NULL,
  level INTEGER NOT NULL, sprouts INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS videos_best ON videos (score DESC, id);
CREATE TABLE IF NOT EXISTS upgrades (id TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT NOT NULL UNIQUE, made INTEGER NOT NULL, off INTEGER
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS written (day TEXT, sprout TEXT, n INTEGER NOT NULL, PRIMARY KEY (day, sprout)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS list (id INTEGER PRIMARY KEY, version INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS removed_videos (id TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS removed_channels (id TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS removed_sprouts (id TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
`;
// Removed on the admin page, by hand or with the code they joined with. Their scores stay stored but count for
// nothing, so a removal can be undone.
const COUNTS = "sprout NOT IN (SELECT id FROM removed_sprouts)";
const FIELDS = ["title", "channel", "seconds", "uploaded", "score", "kind", "quality", "goal", "themes", "model", "level", "rules"];
const COLUMNS = ["id", "sprout", ...FIELDS];
const SHOWN = ["title", "channel", "seconds", "uploaded", "score", "kind", "quality", "goal", "themes", "level", "sprouts"];
// Writing a row that's already there costs as much as a new one, so rows
// are only replaced when something in them is different.
const replace = (fields) => fields.map((f) => `${f} = excluded.${f}`).join(", ");
const differs = (table, fields) => `(${fields.map((f) => `${table}.${f}`).join(", ")}) IS NOT (${fields.map((f) => `excluded.${f}`).join(", ")})`;

// Most rows one Sprout can have. Tom's library, the biggest, keeps 30,000.
const MAX_PER_SPROUT = 40000;
// Someone's laptop, desktop and a few fresh starts.
export const SPROUTS_PER_INVITE = 5;
const MAX_INVITES = 200;
// Cloudflare's free plan writes 100,000 rows a day, and past that the whole
// list stops until midnight UTC. A new video takes 4. So one Sprout gets a
// tenth (2,500 new videos), and all together leave room for people who
// leave and for the admin page.
export const ROWS_PER_SPROUT = 10000;
export const ROWS_PER_DAY = 70000;
const ALL = "all"; // everyone's row in `written`

export class Store extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(SCHEMA);
    this.upgrade("deep is think or learn", () => {
      const goals = THINK_GOALS.map(() => "?").join(", ");
      for (const table of ["scores", "videos"]) {
        this.sql.exec(`UPDATE ${table} SET kind = CASE WHEN goal IN (${goals}) THEN 'think' ELSE 'learn' END WHERE kind = 'deep'`, ...THINK_GOALS);
      }
    });
    this.upgrade("a code for each friend", () => {
      this.sql.exec("ALTER TABLE sprouts ADD COLUMN invite TEXT"); // null: joined with JOIN_CODE
      this.sql.exec("ALTER TABLE removed_sprouts ADD COLUMN invite TEXT"); // null: removed by hand
    });
    // Goes up with every change to `videos`, so a Sprout can ask whether
    // anything is new without reading the list. It starts at the time, so a
    // number never comes back with another list.
    this.upgrade("the list has a version", () => {
      this.sql.exec("INSERT INTO list (id, version) VALUES (1, ?)", Date.now());
    });
    this.changed = false; // did this change touch `videos`?
    // Kept while this object is awake, to read less.
    this.pages = new Map(); // answers of best(), until something changes
    this.sizes = new Map(); // how many rows a Sprout has
  }

  // A change to what's already stored, made once.
  upgrade(id, change) {
    if (this.has("upgrades", id)) return;
    this.ctx.storage.transactionSync(() => {
      change();
      this.sql.exec("INSERT INTO upgrades (id, at) VALUES (?, ?)", id, Date.now());
    });
  }

  // Returns what's wrong, or null when this Sprout is in. `code` is the hash
  // of a friend's own code, or null when it knew JOIN_CODE.
  join(sprout, code) {
    const invite = code === null ? null : this.sql.exec("SELECT id FROM invites WHERE code = ? AND off IS NULL", code).toArray()[0]?.id;
    if (invite === undefined) return "wrong code";
    const removed = this.sql.exec("SELECT invite FROM removed_sprouts WHERE id = ?", sprout).toArray()[0];
    if (removed && removed.invite === null) return "removed";
    const mine = this.sql.exec("SELECT invite FROM sprouts WHERE id = ?", sprout).toArray()[0];
    // Joined before, and still in: it stays with the code it came with.
    if (mine && !removed) return null;
    if (invite !== null && this.count("SELECT COUNT(*) AS n FROM sprouts WHERE invite = ? AND id <> ?", invite, sprout) >= SPROUTS_PER_INVITE) return "code used up";
    this.change(() => {
      this.sql.exec("INSERT INTO sprouts (id, joined, invite) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET invite = excluded.invite", sprout, Date.now(), invite);
      // Its old code was switched off, and this one works: it's back.
      if (removed) this.putBack([sprout]);
    });
    return null;
  }

  // Every change to the list goes through here.
  change(work) {
    this.pages.clear();
    this.changed = false;
    return this.ctx.storage.transactionSync(() => {
      const result = work();
      if (this.changed) this.sql.exec("UPDATE list SET version = version + 1");
      return result;
    });
  }

  version() {
    return this.sql.exec("SELECT version FROM list").one().version;
  }

  // Writes to what everybody sees.
  show(query, ...args) {
    const n = this.write(query, ...args);
    if (n) this.changed = true;
    return n;
  }

  known(sprout) {
    return this.has("sprouts", sprout) && !this.has("removed_sprouts", sprout);
  }

  // Returns { saved: how many } or { error }.
  save(sprout, rows) {
    if (!this.known(sprout)) return { error: "not joined" };
    const day = new Date().toISOString().slice(0, 10);
    const used = Object.fromEntries(this.sql.exec("SELECT sprout, n FROM written WHERE day = ? AND sprout IN (?, ?)", day, sprout, ALL).toArray().map((r) => [r.sprout, r.n]));
    if (used[sprout] >= ROWS_PER_SPROUT || used[ALL] >= ROWS_PER_DAY) return { error: "enough for today" };
    let mine = this.sizes.get(sprout) ?? this.count("SELECT COUNT(*) AS n FROM scores WHERE sprout = ?", sprout);
    let saved = 0;
    let wrote = 0;
    this.change(() => {
      for (const row of rows) {
        if (row.low) {
          wrote += this.low(sprout, row);
          saved++;
          continue;
        }
        const exists = this.count("SELECT COUNT(*) AS n FROM scores WHERE id = ? AND sprout = ?", row.id, sprout) > 0;
        if (!exists && mine >= MAX_PER_SPROUT) continue;
        const n = this.write(
          `INSERT INTO scores (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map(() => "?").join(", ")})
           ON CONFLICT (id, sprout) DO UPDATE SET ${replace(FIELDS)} WHERE ${differs("scores", FIELDS)}`,
          row.id, sprout, ...FIELDS.map((f) => row[f])
        );
        if (!exists) mine++;
        if (n) wrote += n + this.settle(row.id);
        saved++;
      }
      if (wrote) {
        if (!used[ALL]) this.sql.exec("DELETE FROM written WHERE day <> ?", day);
        for (const who of [sprout, ALL]) {
          this.sql.exec("INSERT INTO written (day, sprout, n) VALUES (?, ?, ?) ON CONFLICT (day, sprout) DO UPDATE SET n = n + excluded.n", day, who, wrote);
        }
      }
    });
    this.sizes.set(sprout, mine);
    return { saved };
  }

  // Runs a query that changes something. Returns the rows Cloudflare counts.
  write(query, ...args) {
    return this.sql.exec(query, ...args).rowsWritten;
  }

  // "Not good" only matters where someone else says it is: then it's kept as
  // a score of 0 with nothing about the video, so a closer check can take a
  // video off the list. Otherwise this Sprout's score is just removed.
  low(sprout, { id, level, rules }) {
    let n = this.write("DELETE FROM scores WHERE id = ? AND sprout = ?", id, sprout);
    if (this.count(`SELECT COUNT(*) AS n FROM scores WHERE id = ? AND score > 0 AND ${COUNTS}`, id) > 0) {
      n += this.write(
        "INSERT INTO scores (id, sprout, title, channel, score, kind, themes, model, level, rules) VALUES (?, ?, '', '', 0, 'low', '[]', '', ?, ?)",
        id, sprout, level, rules
      );
    }
    return n + this.settle(id);
  }

  // The answer everybody sees: among the closest checks (the bigger model,
  // then the newest rules) the middle score, the lower of two. So neither
  // one generous Sprout nor one spoilsport decides for everyone.
  settle(id) {
    const rows = this.sql
      .exec(`SELECT * FROM scores WHERE id = ? AND ${COUNTS} ORDER BY level DESC, rules DESC, score ASC, sprout`, id)
      .toArray();
    const closest = rows.filter((r) => r.level === rows[0].level && r.rules === rows[0].rules); // lowest score first
    const b = closest[Math.floor((closest.length - 1) / 2)];
    const good = rows.filter((r) => r.score > 0).length;
    const gone = good ? 0 : this.write("DELETE FROM scores WHERE id = ? AND score = 0", id);
    if (!good || b.score === 0 || this.has("removed_videos", id) || this.has("removed_channels", b.channel)) {
      return gone + this.show("DELETE FROM videos WHERE id = ?", id);
    }
    return this.show(
      `INSERT INTO videos (id, ${SHOWN.join(", ")}) VALUES (?, ${SHOWN.map(() => "?").join(", ")})
       ON CONFLICT (id) DO UPDATE SET ${replace(SHOWN)} WHERE ${differs("videos", SHOWN)}`,
      id, ...SHOWN.map((f) => (f === "sprouts" ? good : b[f]))
    );
  }

  // Everything a Sprout sent, and the Sprout itself.
  forget(sprout) {
    let removed = 0;
    this.sizes.delete(sprout);
    this.change(() => {
      const ids = this.sql.exec("SELECT id FROM scores WHERE sprout = ?", sprout).toArray();
      this.sql.exec("DELETE FROM scores WHERE sprout = ?", sprout);
      for (const { id } of ids) this.settle(id);
      this.sql.exec("DELETE FROM sprouts WHERE id = ?", sprout);
      this.sql.exec("DELETE FROM written WHERE sprout = ?", sprout);
      removed = ids.length;
    });
    return removed;
  }

  // Best first, a page at a time. `after` is the last video of the page before.
  best({ limit, after }) {
    const key = after ? `${after.score}.${after.id}` : "";
    if (!this.pages.has(key)) {
      if (this.pages.size >= 20) this.pages.clear();
      this.pages.set(key, this.readBest({ limit, after }));
    }
    return this.pages.get(key);
  }

  readBest({ limit, after }) {
    const rows = after
      ? this.sql.exec(
          "SELECT * FROM videos WHERE score < ? OR (score = ? AND id > ?) ORDER BY score DESC, id LIMIT ?",
          after.score, after.score, after.id, limit + 1
        ).toArray()
      : this.sql.exec("SELECT * FROM videos ORDER BY score DESC, id LIMIT ?", limit + 1).toArray();
    const more = rows.length > limit;
    const videos = rows.slice(0, limit).map((r) => ({ ...r, themes: JSON.parse(r.themes) }));
    return { videos, more, people: this.people(), version: this.version() };
  }

  people() {
    return this.count("SELECT COUNT(*) AS n FROM sprouts s WHERE EXISTS (SELECT 1 FROM scores WHERE sprout = s.id AND score > 0) AND s.id NOT IN (SELECT id FROM removed_sprouts)");
  }

  // ---------- For the admin page ----------
  removeVideo(id, removed) {
    this.change(() => {
      if (removed) this.sql.exec("INSERT OR IGNORE INTO removed_videos (id, at) VALUES (?, ?)", id, Date.now());
      else this.sql.exec("DELETE FROM removed_videos WHERE id = ?", id);
      this.settle(id);
    });
  }

  // Known by its name, the only thing about it that's stored.
  removeChannel(name, removed) {
    this.change(() => {
      if (removed) this.sql.exec("INSERT OR IGNORE INTO removed_channels (id, at) VALUES (?, ?)", name, Date.now());
      else this.sql.exec("DELETE FROM removed_channels WHERE id = ?", name);
      for (const { id } of this.sql.exec("SELECT DISTINCT id FROM scores WHERE channel = ?", name).toArray()) this.settle(id);
    });
  }

  removeSprout(sprout, removed) {
    this.change(() => {
      if (!removed) return this.putBack([sprout]);
      // By hand counts for more than a code that's switched off: a new code doesn't undo it.
      this.sql.exec("INSERT INTO removed_sprouts (id, at) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET invite = NULL", sprout, Date.now());
      this.settleAll([sprout]);
    });
  }

  putBack(sprouts) {
    for (const sprout of sprouts) this.sql.exec("DELETE FROM removed_sprouts WHERE id = ?", sprout);
    this.settleAll(sprouts);
  }

  // Every video these Sprouts scored, each once.
  settleAll(sprouts) {
    const ids = new Set();
    for (const sprout of sprouts) for (const { id } of this.sql.exec("SELECT id FROM scores WHERE sprout = ?", sprout).toArray()) ids.add(id);
    for (const id of ids) this.settle(id);
  }

  // A code of its own for each friend. Only its hash is kept. False when
  // there are too many.
  invite(id, name, code) {
    if (this.count("SELECT COUNT(*) AS n FROM invites") >= MAX_INVITES) return false;
    this.sql.exec("INSERT INTO invites (id, name, code, made) VALUES (?, ?, ?, ?)", id, name, code, Date.now());
    return true;
  }

  // Off: nobody can join with this code, and the Sprouts that did are out
  // until it's on again. A code nobody used is deleted.
  switchInvite(id, off) {
    this.change(() => {
      const sprouts = this.sql.exec("SELECT id FROM sprouts WHERE invite = ?", id).toArray().map((r) => r.id);
      const out = this.sql.exec("SELECT id FROM removed_sprouts WHERE invite = ?", id).toArray().map((r) => r.id);
      if (!off) {
        this.sql.exec("UPDATE invites SET off = NULL WHERE id = ?", id);
        this.putBack(out);
      } else if (!sprouts.length && !out.length) {
        this.sql.exec("DELETE FROM invites WHERE id = ?", id);
      } else {
        const now = Date.now();
        this.sql.exec("UPDATE invites SET off = ? WHERE id = ? AND off IS NULL", now, id);
        for (const sprout of sprouts) this.sql.exec("INSERT OR IGNORE INTO removed_sprouts (id, at, invite) VALUES (?, ?, ?)", sprout, now, id);
        this.settleAll(sprouts);
      }
    });
  }

  // Who shares, and what was removed.
  overview() {
    const sprouts = this.sql.exec(
      `SELECT ids.id AS id, s.joined AS joined, r.at AS removed, COALESCE(s.invite, r.invite) AS invite,
         (SELECT COUNT(*) FROM scores WHERE sprout = ids.id AND score > 0) AS videos,
         (SELECT ROUND(AVG(score), 1) FROM scores WHERE sprout = ids.id AND score > 0) AS average,
         (SELECT COUNT(*) FROM scores WHERE sprout = ids.id AND score = 0) AS noes
       FROM (SELECT id FROM sprouts UNION SELECT id FROM removed_sprouts) ids
       LEFT JOIN sprouts s ON s.id = ids.id LEFT JOIN removed_sprouts r ON r.id = ids.id
       ORDER BY s.joined`
    ).toArray();
    const removedVideos = this.sql.exec(
      `SELECT r.id AS id, r.at AS removed, (SELECT title FROM scores WHERE id = r.id AND score > 0 LIMIT 1) AS title
       FROM removed_videos r ORDER BY r.at DESC LIMIT 500`
    ).toArray();
    const removedChannels = this.sql.exec("SELECT id, at AS removed FROM removed_channels ORDER BY at DESC LIMIT 500").toArray();
    const invites = this.sql.exec("SELECT id, name, made, off, (SELECT COUNT(*) FROM sprouts WHERE invite = invites.id) AS sprouts FROM invites ORDER BY made").toArray();
    return { invites, sprouts, removedVideos, removedChannels };
  }

  // Which Sprouts scored each of these videos.
  sharedBy(ids) {
    return ids.map((id) =>
      this.sql.exec(`SELECT sprout FROM scores WHERE id = ? AND score > 0 AND ${COUNTS} ORDER BY sprout`, id).toArray().map((r) => r.sprout)
    );
  }

  has(table, id) {
    return this.sql.exec(`SELECT 1 FROM ${table} WHERE id = ?`, id).toArray().length > 0;
  }

  count(query, ...args) {
    return this.sql.exec(query, ...args).one().n;
  }
}
