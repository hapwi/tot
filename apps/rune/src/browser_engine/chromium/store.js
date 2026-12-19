// Keep the store's layout, search and account UI. A listing activation can
// only ask Rune to display a review for the currently committed URL.
label => {
  if (location.origin !== "https://chromewebstore.google.com") return;
  if (window.__totStore) return window.__totStore.update(label);

  const styles = new CSSStyleSheet();
  styles.replaceSync(`
    button.Bd8P3, button[jsname="wQO0od"], .gSrP5d:has(button[jsname="oGfC5c"]),
    div:has(> iframe[name="callout"][role="presentation"][src="about:blank"]:only-child) {
      display: none !important;
    }
    .tot-store-action {
      appearance: none; border: 0; border-radius: 24px; min-height: 40px;
      padding: 0 24px; background: #0b57d0; color: white; cursor: pointer;
      font: 500 14px/20px "Google Sans", Roboto, sans-serif; white-space: nowrap;
    }
    .tot-store-action:hover { background: #174ea6; box-shadow: 0 1px 3px #0003 }
    .tot-store-action:active { background: #184587 }
    .tot-store-action:focus-visible { outline: 2px solid #0b57d0; outline-offset: 3px }
  `);
  document.adoptedStyleSheets.push(styles);

  const controls = 'button, a[href*="google.com/chrome/"], [role=button]';
  const chrome = /^(Install Chrome|Switch to Chrome|Get Chrome)$/i;
  const action = document.createElement("button");
  action.type = "button";
  action.className = "tot-store-action";
  let clicked = 0;
  action.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    if (event.isTrusted) clicked = performance.now();
  });

  function adapt(control) {
    if (!control || control === action) return;
    if (control.matches('button.Bd8P3, button[jsname="wQO0od"]') ||
        /^(Add to Chrome|Remove from Chrome)$/i.test(control.textContent.trim())) {
      control.style.setProperty("display", "none", "important");
      if (label && !action.isConnected) control.after(action);
    } else if (chrome.test(control.textContent.trim())) {
      control.style.setProperty("display", "none", "important");
    }
  }
  const observer = new MutationObserver(changes => {
    for (const change of changes) {
      const element = change.target.nodeType === Node.ELEMENT_NODE ? change.target : change.target.parentElement;
      adapt(element?.closest(controls));
      for (const node of change.addedNodes) {
        if (node.matches?.(controls)) adapt(node);
        node.querySelectorAll?.(controls).forEach(adapt);
      }
    }
    if (label && !action.isConnected) adapt(document.querySelector('button[jsname="wQO0od"], button.Bd8P3'));
  });
  observer.observe(document, { subtree: true, childList: true, characterData: true });

  window.__totStore = {
    update(next) {
      label = next;
      clicked = 0;
      if (!label) action.remove();
      else action.textContent = label;
      document.querySelectorAll(controls).forEach(adapt);
    },
    async takeClick() {
      // Chromium may dispatch the native mouse-up just after the CDP request.
      if (!clicked) await new Promise(resolve => requestAnimationFrame(resolve));
      const recent = clicked > 0 && performance.now() - clicked < 700;
      clicked = 0;
      return recent;
    },
  };
  window.__totStore.update(label);
}
