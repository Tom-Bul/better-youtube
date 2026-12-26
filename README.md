# Sprout

(Formerly Better YouTube; the add-on ID, storage keys and the
`Downloads/better-youtube` folder keep the old name so saved data carries over.)

A Firefox / Zen Browser extension that strips the attention traps out of YouTube,
so it serves you instead of keeping you hooked.

## Step 1 (this release): de-clutter

Each switch can be turned on or off from the toolbar button:

| Switch | Default |
| --- | --- |
| Hide Shorts (and play Shorts links as normal videos) | on |
| Replace the home feed with a search box | off |
| Hide recommendations next to videos | off |
| Hide end screens | on |
| Turn off autoplay | on |
| Hide the notification count | on |
| Hide comments | off |

## Step 2: local AI filter

Every video card YouTube shows you (home feed, "up next", search, channel
pages) is sorted into a kind by a small model running on your own computer through
[Ollama](https://ollama.com). Scoring happens on your machine (sharing scores
with other Sprout users is a separate, optional feature). Cards below the
threshold for your chosen strictness are hidden (or blurred, if you prefer).
Scores are remembered, so each video is only rated once.

Default model: `gemma4:e2b-it-qat` (Gemma 4, small quantised build). On the
65-video benchmark (old 0-10 scoring) it got 92% against gemma3:4b's 94%,
at about a third of the time per video on a MacBook Air M3. Any Ollama model can be set in the panel.

Setup on a Mac:
1. Install Ollama from https://ollama.com/download and open it.
2. In Terminal: `ollama pull gemma4:e2b-it-qat` (Scout, the quick AI)
   and, with 16 GB of memory or more, `ollama pull gemma4:e4b-it-qat` (Sage, which checks the best videos again)
3. Open the extension's panel: it should say "Connected".

If the panel says Ollama is blocking the extension, run
`launchctl setenv OLLAMA_ORIGINS "moz-extension://*"` and restart Ollama.

On Windows (11, or 10 22H2) the steps are the same, in PowerShell opened after
installing Ollama; the command for a blocked extension is
`setx OLLAMA_ORIGINS "moz-extension://*"`. The setup page (`popup/welcome.html`)
shows the steps for the computer it runs on: `.os-mac` or `.os-win`.

Scoring runs in two phases:
1. **Instant, for every card on the page:** saved scores, the channel's
   record, rules for obvious junk (clips under a minute, pranks, "gone
   wrong"...) and a small word model (`src/quick.js`) that learns from every
   AI score and every mark you give (−/+ or a kind). It only answers when it is confident. Its
   guesses show as an italic "~7/10 quick" badge.
2. **Then the AI model** scores what has no final score, on-screen videos
   first, using title, channel, length, views, age and description, plus
   your latest marks as examples. Models answer in one short line per video
   (`v0 learn:mid history`), JSON only as a fallback, which keeps answers fast. Its score replaces any quick guess.
3. **Full check, in the background:** the AI looks at one video at a time
   again, now with its thumbnail (through the model's vision). The video's
   own page (full description, tags, YouTube category) is opened only when
   that look could change the result, and at most 150 times a day.
   Transcripts aren't read. The result is saved, so it only happens once
   per video. Videos about to be hidden go first. A full check never makes
   on-screen videos wait: it is cancelled and retried later whenever they
   need the model.

Saved scores remember which model gave them. After switching models, the
old scores still show at once, as provisional ("~7"), until the new model
has scored those videos again.

Kinds (0.28.0, "what do I get from this video?") and their score bands:
learn, make and think 6–8, news 3–5, fun 3–5, junk 0–2, music (🎵, no
score). The model also rates a video low, mid, high or top for its kind,
which picks the score inside the band; 9 and 10 need Scout and Sage to
both rate a learn, make or think video highly. Learn or think videos whose
themes are about films, games or fiction count as fun. Lenient hides junk;
Balanced also hides low-effort fun and news; "Growth only" keeps just
learn, make and think. Music is up to the music switch in the top bar.
Scores from before 0.28.0 ("deep dive", "gaming") are renamed when read
and sorted again in the background. Small models asked directly for a 0–10
number put almost everything at 6, hence kinds plus a rating.
History, Watch later and playlists show badges but hide nothing. Small models asked directly for
a 0–10 number put almost everything at 6, hence kinds plus a rating.

Music (songs, albums, mixes, jazz/lo-fi playlists) isn't scored: it gets a
🎵 badge and is never filtered. Obvious music titles are recognised
instantly (titles, "- Topic"/VEVO channels, channels that only post music);
the AI sorts the rest.

Each video gets a score badge with −/+ and a menu (pick its kind, hide it,
hide the channel): your mark always beats every model and is kept as
labelled data. Channels whose videos score consistently (5+
scores within 1 point) are scored from their history without the model.

The panel's "Open log" page lists every model request with timings, runs a
65-video hand-labelled benchmark (`extension/bench/benchmark.json`) against
any models, and saves the log to `Downloads/better-youtube/`.

Review model (0.14.0): when the fast model has had nothing to do for 8 s,
a slower, better model (default `gemma4:e4b-it-qat`, ~3 GB in memory; pull it with
`ollama pull gemma4:e4b-it-qat`; gemma4:12b was too heavy for a 16 GB Air) checks saved videos again with everything a full
check sees, best scores first, resting 3 s between videos. On-screen work
stops it at once. Its verdict is marked `refined` and is never replaced by
the fast model. Settings: `reviewOn`, `reviewModel`.

Library (0.10.0): every video YouTube shows you is remembered with its
title, channel, length, views, age and where it appeared, along with how
much of it you watched (time per day, kept for the weekly view). Full checks
also name 1–3 themes per video; themes of good videos (6+ or marked up), weighted
by what you open and finish, become suggested goals. All of it stays in the
browser's local storage on your computer. The optional home page ("Home
page" switch) shows it as shelves and a library.

Coming next: recommendations steered by your own goals. Roadmap:
https://claude.ai/artifact/4YNVU5NNNtKndCVbLiiova

## Keeping your data

Firefox deletes an add-on's saved data (scores, your marks, the library,
watch history) when the add-on is removed, and an add-on loaded as
"temporary" is removed on every restart. To keep it:

1. Once, in `about:config`, set `extensions.webextensions.keepStorageOnUninstall`
   and `extensions.webextensions.keepUuidOnUninstall` to `true`. Data then
   survives removing and adding the add-on.
2. A backup goes to `Downloads/better-youtube/backup-<account>.json` twice
   a day and a few minutes after you mark a video. Before 0.34.0 the file was
   just `backup.json`; it still loads. Load it back from the
   welcome page after a fresh install. Older copies are in `backups/` there:
   one for each day of the week and one from the start of each month, written
   over a week and a year later, so 19 at most per account. A library that
   began after a reinstall gets files with `new-start` in the name, so it
   can't replace the good ones; **Back up now**, clicked twice, makes it the
   main one.

Old videos leave the library right after a backup that has them: junk and
news 30 days after YouTube last showed them, fun and music after 90. What you
opened or marked and what scored 6 or more always stays, and so do all scores.

## More than one YouTube account

Each YouTube account has its own library, goals, marks, watch data, sharing
and log (`src/account.js`). The first account that signs in keeps what was
there before; other accounts start empty, and nothing is mixed. Signed out,
Sprout uses a separate, empty library. Settings and the AI model are the same
for everyone. All of it stays in the browser, so accounts aren't protected
from someone who uses the same computer.

## Install in Zen / Firefox

**Quick try (lasts until you restart the browser):**
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and pick the `.zip` (or `extension/manifest.json`).

**Permanent install with automatic updates:** every push to `main` runs
`.github/workflows/release.yml`, which has Mozilla sign the extension as a
private, unlisted add-on, publishes the signed `.xpi` under
[Releases](../../releases), and updates `updates.json` on the `updates`
branch. Install the latest `.xpi` from Releases once; after that Zen updates
it by itself (about once a day, or right away via "Check for Updates" on its
add-ons page). The workflow needs the repository secrets `AMO_JWT_ISSUER` and
`AMO_JWT_SECRET` from https://addons.mozilla.org/developers/addon/api/key/,
and the repository must be public so Zen can download updates.

## Development

```sh
npm install
npm test        # unit tests
npm run lint    # Mozilla's extension linter
npm run build   # zip in dist/
```

Layout, in `extension/`:

| File | What it does |
| --- | --- |
| `src/settings.js`, `src/account.js` | the settings, and one library per YouTube account |
| `src/filter.js`, `src/quick.js`, `src/musickind.js`, `src/deeper.js`, `src/other.js` | rules, scoring and the AI's prompts (no browser needed) |
| `src/library.js` | what the library remembers, and how it's sorted |
| `src/background.js` | talks to Ollama, saves scores, answers the pages |
| `src/backup.js` | the backup files, saving and restoring (part of the background) |
| `src/share.js` | the shared list |
| `src/content.js`, `src/ai-content.js`, `src/swap.js`, `src/watch.js`, `src/ui.js` | on youtube.com: finds the cards, filters, swaps, and draws the badges |
| `src/home-base.js`, `src/home-shelves.js`, `src/home-video.js`, `src/home.js` | the Sprout page, its look on videos and in search, the bar and the switch; `home-base.js` explains how they fit together |
| `src/hide.css`, `src/home.css` | the hiding, and Sprout's look |
| `popup/` | the settings panel |
