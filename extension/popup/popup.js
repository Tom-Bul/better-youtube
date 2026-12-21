/* global BYT, browser */
const list = document.getElementById("features");

browser.storage.sync.get(BYT.DEFAULTS).then((stored) => {
  const settings = BYT.withDefaults(stored);
  for (const f of BYT.FEATURES) {
    const li = document.createElement("li");
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = settings[f.key];
    box.addEventListener("change", () => {
      browser.storage.sync.set({ [f.key]: box.checked });
    });
    const text = document.createElement("span");
    const name = document.createElement("strong");
    name.textContent = f.label;
    const hint = document.createElement("small");
    hint.textContent = f.hint;
    text.append(name, hint);
    label.append(box, text);
    li.append(label);
    list.append(li);
  }
});
