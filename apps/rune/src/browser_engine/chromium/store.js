// Chromium's standalone installer opens outside Tot and bypasses its extension
// profile. Leave browsing to the store and installation to the local toolbar.
(() => {
  if (location.origin !== "https://chromewebstore.google.com" || window.__totStore) return;
  const install = "button.Bd8P3";
  const chrome = /^(Add to Chrome|Remove from Chrome|Install Chrome|Switch to Chrome)$/i;
  function hide(node) {
    if (node.matches(install) || chrome.test(node.textContent.trim())) {
      node.style.setProperty("display", "none", "important");
      node.disabled = true;
    }
  }
  function sync() {
    document.querySelectorAll("button, a[href*='google.com/chrome/'], [role=button]").forEach(hide);
    for (const node of document.querySelectorAll("div, section")) {
      if (node.childElementCount > 5 || !node.firstElementChild) continue;
      const text = node.textContent.trim();
      if (text.length < 100 && text.startsWith("Switch to Chrome to install extensions and themes")) {
        node.style.setProperty("display", "none", "important");
      }
    }
  }
  window.__totStore = new MutationObserver(sync);
  window.__totStore.observe(document, { subtree: true, childList: true, characterData: true });
  sync();
})();
