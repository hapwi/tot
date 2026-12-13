/* oxlint-disable-next-line no-unused-expressions -- Passed as a function to Chromium. */
(function (url) {
    // Browse runs this fixed read in its isolated world. No agent-supplied code
    // or selectors, frame contents, form values, or changes to the page.
    if (location.href !== url || !/^https?:$/.test(location.protocol) || !document.body) return null;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const visibility = new WeakMap();
    const skip = "script,style,template,noscript,input,textarea,select,[contenteditable],iframe,object,embed,[hidden],[inert]";
    const lines = [];
    let length = 0;
    let scanned = 0;
    let truncated = false;
    while (walker.nextNode()) {
        if (++scanned > 8000) { truncated = true; break; }
        const node = walker.currentNode;
        const value = node.data.replace(/\s+/g, " ").trim();
        const el = node.parentElement;
        if (!value || !el) continue;
        if (!visibility.has(el)) {
            visibility.set(el, !el.closest(skip)
                && el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
                && [...el.getClientRects()].some(rect => rect.width > 1 && rect.height > 1));
        }
        if (!visibility.get(el)) continue;
        const remaining = 10000 - length;
        if (value.length > remaining) {
            if (remaining > 0) lines.push(value.slice(0, remaining).replace(/[\uD800-\uDBFF]$/, ""));
            truncated = true;
            break;
        }
        lines.push(value);
        length += value.length + 1;
    }
    return { text: lines.join("\n"), truncated };
})
