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
