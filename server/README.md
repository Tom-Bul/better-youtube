# Sprout's shared list

A small Cloudflare Worker that keeps the good videos (6 and up) Sprouts have
found, so other Sprout users can see them. The AI never runs here: scores come from
people's own computers.

- **Stored per video:** YouTube's video id, title, channel, length, upload
  time, and the AI's score, kind, goal and themes, with the model that gave it.
- **Stored per Sprout:** the hash of a random token that Sprout made. No
  names, accounts, addresses, watch history or personal marks.
- **Published:** the videos, and how many Sprouts scored each. Never who.
- **Same rules for everyone:** these scores are made without anybody's own
  marks. Personal scores stay on each person's computer.

`src/index.js` answers requests, `src/check.js` decides what is accepted and
`src/store.js` is the database (SQLite inside one Durable Object).

`npm test` runs the real server and database on your computer.

## Putting it online

In Cloudflare: Workers & Pages, Create application, GitHub, choose this
repository, set the root directory to `server` and deploy. Then, in the
Worker's Settings, add a **secret** called `JOIN_CODE` with 12 or more
characters. Until it is set, nobody can share anything. Every push to `main`
deploys again.
