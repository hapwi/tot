/* oxlint-disable-next-line no-unused-expressions -- Passed as a function to Chromium. */
({kind, input, url, scope, refPrefix}) => {
    const done = JSON.stringify;
    if (location.href !== url || !["http:", "https:"].includes(location.protocol)) return "null";
    const body = document.body;
    if (!body) return "null";
    const privateTarget = "input[type=password],input[type=file],input[type=hidden],iframe,object,embed,[autocomplete*=password],[autocomplete=one-time-code],[autocomplete^=cc-]";
    const textField = "input:not([type]),input[type=text],input[type=search],input[type=email],input[type=tel],input[type=url]";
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
    const actionable = el => visible(el) && inViewport(el) &&
        !el.matches(":disabled") && !el.closest("[aria-disabled=true]");
    const unobscured = (el, x, y) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(x ?? r.left + r.width / 2, y ?? r.top + r.height / 2));
    };
    const click = (el, x, y) => {
        const label = el.closest("label");
        const link = el.closest("a");
        if ((label && forbidden(label.control)) || el.closest("[download]") ||
            (link && !["http:", "https:"].includes(link.protocol)) || !unobscured(el, x, y)) return false;
        el.click();
        return true;
    };
    const submit = (form, button) => {
        const action = new URL((button?.getAttribute("formaction") ?? form.getAttribute("action")) ||
            location.href, document.baseURI);
        const target = button?.getAttribute("formtarget") ?? form.getAttribute("target") ??
            document.querySelector("base[target]")?.target;
        if (!["http:", "https:"].includes(action.protocol) || (target && target.toLowerCase() !== "_self")) return false;
        if (button) return actionable(button) && button.type !== "image" && click(button);
        HTMLFormElement.prototype.requestSubmit.call(form);
        return true;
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
    const lookup = (locator = input.locator ?? input.selector) => {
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
            const mp4 = 'video/mp4; codecs="avc1.42E01E, mp4a.40.2"';
            const mediaSupport = globalThis.totMediaSupport ??= {
                h264Aac: !!document.createElement("video").canPlayType(mp4),
                h264AacMse: !!globalThis.MediaSource?.isTypeSupported(mp4),
            };
            const videos = [];
            for (const video of document.querySelectorAll("video")) {
                if (videos.length === 4) break;
                if (!visible(video) || !inViewport(video)) continue;
                videos.push({ paused: video.paused, currentTime: video.currentTime,
                    readyState: video.readyState, error: video.error?.code ?? null });
            }
            return done({
                visibleText: text.slice(0, 4000),
                accessibilityTree: tree,
                interactiveElements: elements,
                inspectionScope: "Top-level viewport only, with up to 64 controls and no private fields or frame contents.",
                media: { ...mediaSupport, videos },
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
                (!input.urlIncludes || location.href.split(/[?#]/, 1)[0].includes(input.urlIncludes)) });
        }
        const el = lookup(input.source ?? input.locator ?? input.selector);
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
        if (!actionable(el)) return "null";
        const point = node => {
            const r = node.getBoundingClientRect();
            return { clientX: input.x ?? r.left + r.width / 2, clientY: input.y ?? r.top + r.height / 2 };
        };
        const mouse = (node, type, extra = {}) => node.dispatchEvent(new MouseEvent(type,
            { ...point(node), view: window, bubbles: true, composed: true, cancelable: true, ...extra }));
        if (kind === "hover" && unobscured(el, input.x, input.y)) {
            mouse(el, "mouseover");
            mouse(el, "mouseenter", { bubbles: false });
            mouse(el, "mousemove");
            return done({ hovered: true });
        }
        if (kind === "drag") {
            const target = lookup(input.target);
            if (!actionable(target) || !unobscured(el) || !unobscured(target)) return "null";
            const dataTransfer = new DataTransfer();
            const drag = (node, type) => node.dispatchEvent(new DragEvent(type,
                { ...point(node), dataTransfer, bubbles: true, cancelable: true }));
            if (!drag(el, "dragstart")) return "null";
            drag(target, "dragenter");
            const allowed = !drag(target, "dragover");
            if (allowed && actionable(target)) drag(target, "drop");
            drag(el, "dragend");
            return allowed ? done({ dragged: true }) : "null";
        }
        if (kind === "click") {
            const button = { left: 0, middle: 1, right: 2 }[input.button ?? "left"];
            for (let detail = 1; detail <= (input.clickCount ?? 1); detail++) {
                if (!actionable(el) || !unobscured(el, input.x, input.y)) return "null";
                if (button) {
                    mouse(el, button === 2 ? "contextmenu" : "auxclick", { detail, button });
                } else {
                    if (!click(el, input.x, input.y)) return "null";
                    if (detail === 2) mouse(el, "dblclick", { detail });
                }
            }
            return done({ clicked: true });
        }
        if (kind === "press" && unobscured(el)) {
            if (input.key !== "Enter" || input.modifiers?.length) {
                const mods = new Set(input.modifiers);
                const init = { key: input.key === "Space" ? " " : input.key, code: input.key,
                    altKey: mods.has("Alt"), shiftKey: mods.has("Shift"),
                    ctrlKey: mods.has("Control") || (mods.has("ControlOrMeta") && !navigator.platform.includes("Mac")),
                    metaKey: mods.has("Meta") || (mods.has("ControlOrMeta") && navigator.platform.includes("Mac")),
                    bubbles: true, cancelable: true, composed: true };
                const proceed = el.dispatchEvent(new KeyboardEvent("keydown", init));
                if (proceed && input.key === "Tab") {
                    const fields = [...document.querySelectorAll("a[href],button,textarea,input,select,[tabindex],[contenteditable]")]
                        .filter(node => node.tabIndex >= 0 && visible(node) && !node.matches(":disabled"));
                    const step = init.shiftKey ? -1 : 1;
                    fields[(fields.indexOf(el) + step + fields.length) % fields.length]?.focus();
                } else if (proceed && input.key === "Space" && el.matches("button,input[type=checkbox],input[type=radio]")) {
                    click(el);
                }
                el.dispatchEvent(new KeyboardEvent("keyup", init));
                return done({ pressed: true });
            }
            if (el.form && (el.type === "submit" || el.type === "image")) {
                return submit(el.form, el) ? done({ pressed: true }) : "null";
            }
            if (el.matches("button,a[href],summary,input[type=button],input[type=reset]")) {
                return click(el) ? done({ pressed: true }) : "null";
            }
            if (el.matches(textField) && el.form) {
                const form = el.form;
                const button = [...document.querySelectorAll("button,input[type=submit],input[type=image]")]
                    .find(candidate => candidate.form === form && ["submit", "image"].includes(candidate.type));
                // Implicit submission without a submitter requires a single blocking field.
                const blocking = "input:not([type]),input:is([type=text],[type=search],[type=url],[type=tel],[type=email],[type=password],[type=date],[type=month],[type=week],[type=time],[type=datetime-local],[type=number])";
                if (!button && [...form.elements].filter(field => field.matches(blocking)).length !== 1) return "null";
                return submit(form, button) ? done({ pressed: true }) : "null";
            }
            if (el.matches(`${textField},textarea,[contenteditable]`)) {
                // A custom editor can handle these events, but browser grants no trusted key or user activation.
                const key = type => new KeyboardEvent(type, {key: "Enter", code: "Enter", bubbles: true, cancelable: true, composed: true});
                el.dispatchEvent(key("keydown"));
                if (document.activeElement === el && actionable(el) && unobscured(el)) el.dispatchEvent(key("keyup"));
                return done({ pressed: true });
            }
        }
        if (kind === "type" && el instanceof HTMLElement && !el.matches("[readonly]")) {
            if (!unobscured(el)) return "null";
            if (el.matches(`${textField},textarea`) || (el.isContentEditable && el.hasAttribute("contenteditable"))) {
                el.focus({preventScroll: true});
                if (document.activeElement !== el || !actionable(el) || !unobscured(el)) return "null";
            }
            if (el.matches(`${textField},textarea`)) {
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
            return done({ selected: selected.map(option => option.value) });
        }
    } catch {
        // Never echo page/native errors or capture data outside the structured result.
    }
    return "null";
}
