/* global browser */
// First install: open the welcome page, which walks through setting up the
// local AI and explains the badges.
browser.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") {
    browser.tabs.create({ url: browser.runtime.getURL("popup/welcome.html") });
  }
});
