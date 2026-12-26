const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "../extension/popup/welcome.html"), "utf8");

// The setup page as one kind of computer shows it: the other's parts taken out.
function shownOn(os) {
  const other = os === "win" ? "os-mac" : "os-win";
  return html.replace(new RegExp(`<(p|span) class="(?:help )?(?:note )?${other}">[\\s\\S]*?</\\1>`, "g"), "");
}
const steps = (page) => page.slice(page.indexOf('<ol class="steps">'), page.indexOf("</ol>"));

test("setup page: Windows never reads the Mac's words outside the Mac's parts", () => {
  const shared = steps(html)
    .replace(/<div class="help os-mac">[\s\S]*?<\/p>\s*<\/div>/g, "")
    .replace(/<div class="help os-win">[\s\S]*?<\/p>\s*<\/div>/g, "")
    .replace(/<(p|span) class="(?:help )?(?:note )?os-(?:mac|win)">[\s\S]*?<\/\1>/g, "");
  assert.doesNotMatch(shared, /Terminal|PowerShell|launchctl|setx|menu bar|taskbar|About This Mac|⌘|\bMac\b|Windows/);
});

test("setup page: each download step says how to open the window to paste in", () => {
  for (const [os, words] of [["mac", 'type "Terminal"'], ["win", 'type "PowerShell"']]) {
    const page = steps(shownOn(os));
    const model = page.slice(page.indexOf('data-step="model"'), page.indexOf('data-step="sage"'));
    assert.ok(model.includes(words), os);
  }
});
