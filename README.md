# Better YouTube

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

Coming next: a local AI model (via Ollama) that hides junk videos, then
recommendations steered by your own goals.

## Install in Zen / Firefox

**Quick try (lasts until you restart the browser):**
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and pick `better_youtube-0.1.1.zip`
   (or `extension/manifest.json`).

**Permanent install:** Zen only keeps extensions signed by Mozilla, so the
extension is signed as a private, unlisted add-on (`npm run sign`, needs
`WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET` from
https://addons.mozilla.org/developers/addon/api/key/). Open the signed `.xpi`
in Zen to install it.

## Development

```sh
npm install
npm test        # unit tests
npm run lint    # Mozilla's extension linter
npm run build   # zip in dist/
```

Layout: `extension/src/settings.js` lists the switches, `content.js` applies
them on youtube.com, `hide.css` does the hiding, `popup/` is the settings panel.
