# Sprout's shared list

A small Cloudflare Worker that keeps the good videos (6 and up) Sprouts have
found, so other Sprout users can see them. The AI never runs here: scores come from
people's own computers.

- **Stored per video:** YouTube's video id, title, channel, length, upload
  time, and the AI's score, kind, goal and themes, with the model that gave it.
- **Stored per Sprout:** the hash of a random token that Sprout made, the
  join code it used, and how much it sent today. No accounts, addresses,
  watch history or personal marks.
- **Stored per friend's code:** its hash, and the name typed on `/admin`.
- **Shown to Sprouts that joined:** the videos, and how many Sprouts scored
  each. Never who.
- **Privacy note:** `/privacy`. Change it when what is stored changes.
- **Same rules for everyone:** these scores are made without anybody's own
  marks. Personal scores stay on each person's computer.

`src/index.js` answers requests, `src/check.js` decides what is accepted and
`src/store.js` is the database (SQLite inside one Durable Object).

`npm test` runs the real server and database on your computer.

## Inviting friends

Open `/admin` on the server's address, type the admin code and make a join
code for each friend. It's shown once and works for up to 5 Sprouts.
Switching it off shuts those Sprouts out and takes what only they shared off
the list; switching it on brings everything back. `JOIN_CODE` keeps working
too, and is for whoever runs the list.

## Staying free

Cloudflare's free plan allows 100,000 written and 5 million read rows a day.
A new video writes 4 rows, an unchanged one none. One Sprout can write 10,000
rows a day and all together 70,000, so nobody can use up the day for
everyone. After that a Sprout hears "enough for today" and goes on tomorrow.

## Taking things off the list

Open `/admin` on the server's address and type the admin code. There you can
remove a video or a whole channel, which then stays off, or a Sprout, which
takes off what only it shared and keeps it out. All of it can be undone.

A removed person could start over with a new Sprout, so switch off their code.
If they had `JOIN_CODE`, change that instead. Sprouts that already joined don't
need the new one.

The page needs a second **secret**, `ADMIN_CODE`: 16 or more characters, and
not the same as `JOIN_CODE`. Until it is set, nobody can get in.

## Putting it online

In Cloudflare: Workers & Pages, Create application, GitHub, choose this
repository, set the root directory to `server` and deploy. Then, in the
Worker's Settings, add a **secret** called `JOIN_CODE` with 12 or more
characters. Until it is set, nobody can join. Every push to `main`
deploys again.
