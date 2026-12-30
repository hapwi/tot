/* A fixed, reversible document override. Only the validated scheme is input.
   The native engine's color preference is shared by all pages. */
(scheme) => {
    if (!["light", "dark", "system"].includes(scheme) || !["http:", "https:"].includes(location.protocol)) return "null";
    const key = Symbol.for("tot.preview.appearance");
    const notify = document[key]?.restore();
    if (scheme === "system") {
        notify?.();
        return JSON.stringify({ colorScheme: scheme, partial: false });
    }

    const root = document.documentElement.style;
    const previous = [root.getPropertyValue("color-scheme"), root.getPropertyPriority("color-scheme")];
    root.setProperty("color-scheme", scheme, "important");
    const query = /\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/gi;
    const replace = value => value.replace(query, (_, requested) =>
        requested.toLowerCase() === scheme ? "(min-width: 0px)" : "(max-width: -1px)");
    const original = new Map();
    let partial = window.frames.length > 0;
    function visit(sheet) {
        try {
            const media = sheet.media;
            if (media && !original.has(media)) {
                const text = media.mediaText;
                const changed = replace(text);
                if (text !== changed) {
                    media.mediaText = changed;
                    original.set(media, [text, media.mediaText]);
                }
            }
            for (const rule of sheet.cssRules ?? []) {
                if (rule.type === CSSRule.IMPORT_RULE && rule.styleSheet) visit(rule.styleSheet);
                else if (rule.media || rule.cssRules?.length) visit(rule);
            }
        } catch {
            // Never fetch or copy inaccessible cross-origin stylesheets.
            partial = true;
        }
    }
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) visit(sheet);
    // A page often keeps a MediaQueryList from startup. Preserve the original
    // query and object identity, including listeners attached to that object.
    const match = window.matchMedia.bind(window);
    const proto = MediaQueryList.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "matches");
    const rewrites = new WeakMap();
    const observed = [];
    function matches() {
        const media = this.media;
        const changed = replace(media);
        if (media === changed) return descriptor.get.call(this);
        if (!rewrites.has(this)) {
            rewrites.set(this, match(changed));
            if (observed.length < 256) observed.push(new WeakRef(this));
        }
        return descriptor.get.call(rewrites.get(this));
    }
    if (descriptor?.configurable && descriptor.get) {
        Object.defineProperty(proto, "matches", { ...descriptor, get: matches });
    } else {
        partial = true;
    }
    const loaded = e => { if (e.target instanceof HTMLLinkElement && e.target.sheet) visit(e.target.sheet); };
    document.addEventListener("load", loaded, true);
    const observer = new MutationObserver(records => {
        for (const record of records) {
            if (record.target instanceof HTMLStyleElement && record.target.sheet) visit(record.target.sheet);
            for (const node of record.addedNodes) {
                if (node instanceof HTMLStyleElement && node.sheet) visit(node.sheet);
            }
        }
    });
    observer.observe(document.head ?? document.documentElement, { childList: true, subtree: true });
    document[key] = { restore() {
        observer.disconnect();
        document.removeEventListener("load", loaded, true);
        const old = observed.map(ref => ref.deref()).filter(Boolean).map(list => [list, list.matches]);
        if (Object.getOwnPropertyDescriptor(proto, "matches")?.get === matches)
            Object.defineProperty(proto, "matches", descriptor);
        if (root.getPropertyValue("color-scheme") === scheme) root.setProperty("color-scheme", ...previous);
        for (const [media, [text, applied]] of original) {
            if (media.mediaText === applied) media.mediaText = text;
        }
        delete document[key];
        return () => {
            for (const [list, before] of old) {
                if (list.matches !== before) list.dispatchEvent(new MediaQueryListEvent("change", {
                    media: list.media, matches: list.matches
                }));
            }
        };
    }};
    notify?.();
    return JSON.stringify({ colorScheme: scheme, partial });
}
