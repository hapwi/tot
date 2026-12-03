({kind, input, url, scope, refPrefix}) => {
    const done = JSON.stringify;
    if (location.href !== url || !["http:", "https:"].includes(location.protocol)) return "null";
    const body = document.body;
    if (!body) return "null";
    const privateTarget = "input[type=password],input[type=file],input[type=hidden],iframe,object,embed,[autocomplete*=password],[autocomplete=one-time-code],[autocomplete^=cc-]";
    const forbidden = el => !el || el.closest(privateTarget);
    const visible = el => {
        if (forbidden(el) || !el.getClientRects().length || el.closest("[hidden],[inert],[aria-hidden=true]")) return false;
        const style = getComputedStyle(el);
        return style.visibility === "visible" && style.opacity !== "0";
    };
    const inViewport = el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.left < innerWidth && r.top < innerHeight;
    };
    const visibleText = limit => {
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
        let text = "", count = 0;
        while (walker.nextNode() && text.length < limit && count++ < 6000) {
            const el = walker.currentNode.parentElement;
            if (!visible(el) || !inViewport(el) || el.closest("script,style,textarea,input,[contenteditable]")) continue;
            const value = walker.currentNode.nodeValue.slice(0, limit - text.length).trim();
            if (value) text += value + "\n";
        }
        return text.trim().slice(0, limit);
    };
    const lookup = () => {
        const locator = input.locator ?? input.selector;
        if (locator?.startsWith("aria-ref=")) {
            const state = globalThis.totAutomationRefs;
            return state?.scope === scope ? state.entries.get(locator.slice(9)) : null;
        }
        if (locator) {
            const matches = document.querySelectorAll(locator.startsWith("css=") ? locator.slice(4) : locator);
            return matches.length === 1 ? matches[0] : null;
        }
        if (input.x !== undefined) return document.elementFromPoint(input.x, input.y);
        return document.activeElement;
    };
    try {
        if (kind === "snapshot") {
            const references = new Map();
            const elements = [];
            for (const el of document.querySelectorAll("a[href],button,label,input:not([type=hidden]),textarea,select,summary,[role],[contenteditable],[tabindex]")) {
                if (elements.length >= 64) break;
                if (!visible(el) || !inViewport(el)) continue;
                const ref = refPrefix + elements.length;
                references.set(ref, el);
                const role = (el.getAttribute("role") ?? ({
                    A: "link", BUTTON: "button", INPUT: "textbox", TEXTAREA: "textbox", SELECT: "combobox",
                }[el.tagName] ?? el.tagName.toLowerCase())).slice(0, 32);
                const name = (el.getAttribute("aria-label") || el.getAttribute("placeholder") ||
                    (el.matches("a,button,label,summary") ? el.innerText : "") || "").slice(0, 80);
                elements.push({ ref, role, name });
            }
            globalThis.totAutomationRefs = { scope, entries: references };
            const text = visibleText(input.confirm ? 16_000 : 4_000);
            const tree = elements.map(({role, name, ref}) => `${role} "${name}" [ref=${ref}]`).join("\n");
            const unreadFrames = document.querySelectorAll("iframe").length;
            return done({
                visibleText: text.slice(0, 4000),
                accessibilityTree: tree,
                interactiveElements: elements,
                sourceLengths: { unreadFrames },
                layoutViewport: { widthCssPx: innerWidth, heightCssPx: innerHeight,
                    horizontalOverflowCssPx: Math.max(0, document.documentElement.scrollWidth - innerWidth),
                    scrollXCssPx: scrollX, scrollYCssPx: scrollY },
                ...(input.confirm && { confirmations: input.confirm.map(term => ({
                    term,
                    visibleText: text.includes(term) ? "found" : "not-found-in-scanned-text",
                    accessibilityTree: tree.includes(term) ? "found" : "not-found-in-scanned-text",
                    unreadFrames: unreadFrames ? "unknown" : "none",
                })) }),
            });
        }
        if (kind === "wait_for") {
            const target = input.locator || input.selector ? lookup() : null;
            return done({ matched: (!(input.locator || input.selector) || visible(target)) &&
                (!input.text || visibleText(16_000).includes(input.text)) &&
                (!input.urlIncludes || location.href.includes(input.urlIncludes)) });
        }
        const el = lookup();
        if (kind === "scroll") {
            if ((input.locator || input.selector || input.x !== undefined) && !visible(el)) return "null";
            const dx = input.deltaX ?? 0, dy = input.deltaY ?? 0;
            for (let current = el; current && current !== body; current = current.parentElement) {
                const style = getComputedStyle(current);
                if ((dx && /auto|scroll/.test(style.overflowX) && current.scrollWidth > current.clientWidth) ||
                    (dy && /auto|scroll/.test(style.overflowY) && current.scrollHeight > current.clientHeight)) {
                    current.scrollBy({left: dx, top: dy, behavior: "instant"});
                    return done({ scrolled: true });
                }
            }
            scrollBy({left: dx, top: dy, behavior: "instant"});
            return done({ scrolled: true });
        }
        if (!visible(el) || !inViewport(el) || el.matches(":disabled") || el.closest("[aria-disabled=true]")) return "null";
        if (kind === "click") {
            const label = el.closest("label");
            const link = el.closest("a");
            if ((label && forbidden(label.control)) || el.closest("[download]") ||
                (link && !["http:", "https:"].includes(link.protocol))) return "null";
            const r = el.getBoundingClientRect();
            const hit = document.elementFromPoint(input.x ?? (r.left + r.width / 2), input.y ?? (r.top + r.height / 2));
            if (!hit || !el.contains(hit)) return "null";
            el.click();
            return done({ clicked: true });
        }
        if (kind === "type" && el instanceof HTMLElement && !el.matches("[readonly]")) {
            if (el.matches("input:not([type]),input[type=text],input[type=search],input[type=email],input[type=tel],input[type=url],textarea")) {
                const prototype = el.tagName === "INPUT" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
                const set = Object.getOwnPropertyDescriptor(prototype, "value").set;
                set.call(el, input.clear ? input.text : el.value + input.text);
                el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
                return done({ typed: true });
            }
            if (el.isContentEditable && el.hasAttribute("contenteditable")) {
                if (input.clear) el.textContent = "";
                el.appendChild(document.createTextNode(input.text));
                el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
                return done({ typed: true });
            }
        }
        if (kind === "select" && el instanceof HTMLSelectElement) {
            const selected = input.values.map(value => Array.from(el.options).find(option =>
                !option.disabled && !option.closest("optgroup[disabled]") && (option.value === value || option.label === value)));
            if (selected.some(option => !option) || (!el.multiple && selected.length !== 1)) return "null";
            for (const option of el.options) option.selected = selected.includes(option);
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            return done({ selected: input.values });
        }
    } catch {
        // Never echo page/native errors or capture data outside the structured result.
    }
    return "null";
}
