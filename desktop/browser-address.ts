/** Tot's address bar follows T3's URL-or-search flow, without project or environment routing. */
export function normalizeBrowserUrl(raw: string) {
  const value = raw.trim();
  if (!value || value.length > 8192) throw new Error("Enter a website address.");
  const authority = value.split(/[/?#]/)[0];
  const local = /^(?:localhost(?:\.|:|$)|127\.|\[::1\]|0\.0\.0\.0)/i.test(authority);
  const port = /:\d+$/.test(authority);
  const url = new URL(
    /^[a-z][a-z\d+.-]*:\/\//i.test(value)
      ? value
      : `${local || port ? "http" : "https"}://${value}`,
  );
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new Error("Use an HTTP or HTTPS address without credentials.");
  return url.href;
}

const BLOCKED_PAGE_URL = /^(?:about|blob|chrome|chrome-untrusted|data|devtools|file|filesystem|javascript|view-source):/i;

/** Page.navigate is issued by the debugger, so the tab's will-navigate guard does not see it. */
export function automationPageUrl(value: unknown) {
  if (typeof value !== "string") throw new Error("Enter an HTTP or HTTPS preview URL.");
  const url = value.trim();
  if (!url || url.length > 8192) throw new Error("Enter an HTTP or HTTPS preview URL.");
  if (url === "about:blank") return url;
  if (BLOCKED_PAGE_URL.test(url) || (/^[a-z][a-z\d+.-]*:/i.test(url) && !/^https?:/i.test(url)))
    throw new Error("Use an HTTP or HTTPS address.");
  return url;
}

export function resolveBrowserAddress(raw: string) {
  const value = raw.trim();
  if (!value || value.length > 8192) throw new Error("Enter a website or search term.");
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value)) return normalizeBrowserUrl(value);
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(value)?.[1].toLowerCase();
  const hostPort = /^[^/?#:@\s]+:\d+(?:[/?#]|$)/.test(value);
  if (
    scheme &&
    (!hostPort || /^(?:about|blob|data|file|ftp|javascript|mailto|tel|ssh|ws|wss)$/.test(scheme))
  )
    throw new Error("Use an HTTP or HTTPS address.");
  if (!/\s/.test(value)) {
    const authority = value.split(/[/?#]/)[0];
    if (
      hostPort ||
      /^(?:localhost|\[[\da-f:.]+\])(?::\d+)?$/i.test(authority) ||
      authority.includes(".")
    )
      return normalizeBrowserUrl(value);
  }
  return `https://search.brave.com/search?q=${encodeURIComponent(value)}`;
}
