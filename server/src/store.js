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
CREATE TABLE IF NOT EXISTS removed_videos (id TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS removed_channels (id TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS removed_sprouts (id TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
`;
// Removed by hand on the admin page. Their scores stay stored but count for
// nothing, so a removal can be undone.
const COUNTS = "sprout NOT IN (SELECT id FROM removed_sprouts)";
const FIELDS = ["title", "channel", "seconds", "uploaded", "score", "kind", "quality", "goal", "themes", "model", "level", "rules"];
const COLUMNS = ["id", "sprout", ...FIELDS];

// Most rows one Sprout can have. Tom's library, the biggest, keeps 30,000.
const MAX_PER_SPROUT = 40000;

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
  }

  // A change to what's already stored, made once.
  upgrade(id, change) {
    if (this.has("upgrades", id)) return;
    this.ctx.storage.transactionSync(() => {
      change();
      this.sql.exec("INSERT INTO upgrades (id, at) VALUES (?, ?)", id, Date.now());
    });
  }

  // False when this Sprout was removed.
  join(sprout) {
    if (this.has("removed_sprouts", sprout)) return false;
    this.sql.exec("INSERT OR IGNORE INTO sprouts (id, joined) VALUES (?, ?)", sprout, Date.now());
    return true;
  }

  known(sprout) {
    return this.has("sprouts", sprout) && !this.has("removed_sprouts", sprout);
  }

  // Returns the ids saved, or null when this Sprout hasn't joined.
  save(sprout, rows) {
    if (!this.known(sprout)) return null;
    let mine = this.count("SELECT COUNT(*) AS n FROM scores WHERE sprout = ?", sprout);
    const saved = [];
    this.ctx.storage.transactionSync(() => {
      for (const row of rows) {
        if (row.low) {
          this.low(sprout, row);
          saved.push(row.id);
          continue;
        }
        const exists = this.count("SELECT COUNT(*) AS n FROM scores WHERE id = ? AND sprout = ?", row.id, sprout) > 0;
        if (!exists && mine >= MAX_PER_SPROUT) continue;
        this.sql.exec(
          `INSERT INTO scores (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map(() => "?").join(", ")})
           ON CONFLICT (id, sprout) DO UPDATE SET ${FIELDS.map((f) => `${f} = excluded.${f}`).join(", ")}`,
          row.id, sprout, ...FIELDS.map((f) => row[f])
        );
        if (!exists) mine++;
        this.settle(row.id);
        saved.push(row.id);
      }
    });
    return saved;
  }

  // "Not good" only matters where someone else says it is: then it's kept as
  // a score of 0 with nothing about the video, so a closer check can take a
  // video off the list. Otherwise this Sprout's score is just removed.
  low(sprout, { id, level, rules }) {
    this.sql.exec("DELETE FROM scores WHERE id = ? AND sprout = ?", id, sprout);
    if (this.count(`SELECT COUNT(*) AS n FROM scores WHERE id = ? AND score > 0 AND ${COUNTS}`, id) > 0) {
      this.sql.exec(
        "INSERT INTO scores (id, sprout, title, channel, score, kind, themes, model, level, rules) VALUES (?, ?, '', '', 0, 'low', '[]', '', ?, ?)",
        id, sprout, level, rules
      );
    }
    this.settle(id);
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
    if (!good) this.sql.exec("DELETE FROM scores WHERE id = ? AND score = 0", id);
    if (!good || b.score === 0 || this.has("removed_videos", id) || this.has("removed_channels", b.channel)) {
      this.sql.exec("DELETE FROM videos WHERE id = ?", id);
      return;
    }
    this.sql.exec(
      `INSERT OR REPLACE INTO videos (id, title, channel, seconds, uploaded, score, kind, quality, goal, themes, level, sprouts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, b.title, b.channel, b.seconds, b.uploaded, b.score, b.kind, b.quality, b.goal, b.themes, b.level, good
    );
  }

  // Everything a Sprout sent, and the Sprout itself.
  forget(sprout) {
    let removed = 0;
    this.ctx.storage.transactionSync(() => {
      const ids = this.sql.exec("SELECT id FROM scores WHERE sprout = ?", sprout).toArray();
      this.sql.exec("DELETE FROM scores WHERE sprout = ?", sprout);
      for (const { id } of ids) this.settle(id);
      this.sql.exec("DELETE FROM sprouts WHERE id = ?", sprout);
      removed = ids.length;
    });
    return removed;
  }

  // Best first, a page at a time. `after` is the last video of the page before.
  best({ limit, after }) {
    const rows = after
      ? this.sql.exec(
          "SELECT * FROM videos WHERE score < ? OR (score = ? AND id > ?) ORDER BY score DESC, id LIMIT ?",
          after.score, after.score, after.id, limit + 1
        ).toArray()
      : this.sql.exec("SELECT * FROM videos ORDER BY score DESC, id LIMIT ?", limit + 1).toArray();
    const more = rows.length > limit;
    const videos = rows.slice(0, limit).map((r) => ({ ...r, themes: JSON.parse(r.themes) }));
    return { videos, more, people: this.people() };
  }

  people() {
    return this.count("SELECT COUNT(*) AS n FROM sprouts s WHERE EXISTS (SELECT 1 FROM scores WHERE sprout = s.id AND score > 0) AND s.id NOT IN (SELECT id FROM removed_sprouts)");
  }

  // ---------- For the admin page ----------
  removeVideo(id, removed) {
    this.ctx.storage.transactionSync(() => {
      if (removed) this.sql.exec("INSERT OR IGNORE INTO removed_videos (id, at) VALUES (?, ?)", id, Date.now());
      else this.sql.exec("DELETE FROM removed_videos WHERE id = ?", id);
      this.settle(id);
    });
  }

  // Known by its name, the only thing about it that's stored.
  removeChannel(name, removed) {
    this.ctx.storage.transactionSync(() => {
      if (removed) this.sql.exec("INSERT OR IGNORE INTO removed_channels (id, at) VALUES (?, ?)", name, Date.now());
      else this.sql.exec("DELETE FROM removed_channels WHERE id = ?", name);
      for (const { id } of this.sql.exec("SELECT DISTINCT id FROM scores WHERE channel = ?", name).toArray()) this.settle(id);
    });
  }

  removeSprout(sprout, removed) {
    this.ctx.storage.transactionSync(() => {
      if (removed) this.sql.exec("INSERT OR IGNORE INTO removed_sprouts (id, at) VALUES (?, ?)", sprout, Date.now());
      else this.sql.exec("DELETE FROM removed_sprouts WHERE id = ?", sprout);
      for (const { id } of this.sql.exec("SELECT id FROM scores WHERE sprout = ?", sprout).toArray()) this.settle(id);
    });
  }

  // Who shares, and what was removed.
  overview() {
    const sprouts = this.sql.exec(
      `SELECT ids.id AS id, s.joined AS joined, r.at AS removed,
         (SELECT COUNT(*) FROM scores WHERE sprout = ids.id AND score > 0) AS videos
       FROM (SELECT id FROM sprouts UNION SELECT id FROM removed_sprouts) ids
       LEFT JOIN sprouts s ON s.id = ids.id LEFT JOIN removed_sprouts r ON r.id = ids.id
       ORDER BY s.joined`
    ).toArray();
    const removedVideos = this.sql.exec(
      `SELECT r.id AS id, r.at AS removed, (SELECT title FROM scores WHERE id = r.id AND score > 0 LIMIT 1) AS title
       FROM removed_videos r ORDER BY r.at DESC LIMIT 500`
    ).toArray();
    const removedChannels = this.sql.exec("SELECT id, at AS removed FROM removed_channels ORDER BY at DESC LIMIT 500").toArray();
    return { sprouts, removedVideos, removedChannels };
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
