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

/** Page.navigate is issued by the debugger, so the tab's will-navigate guard does not see it. */
export function automationPageUrl(value: unknown) {
  if (value === "about:blank") return value;
  const protocol = typeof value === "string" && URL.canParse(value) ? new URL(value).protocol : "";
  if (protocol !== "http:" && protocol !== "https:")
    throw new Error("Use an HTTP or HTTPS address.");
  return value as string;
}

export function browserTabSiteChange(url: string, previousOrigin: string | null) {
  const page = URL.parse(url);
  if (!page || page.origin === previousOrigin) return null;
  return { origin: page.origin, title: page.host || "Preview", favicon: null };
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
