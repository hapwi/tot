import { normalizeBrowserUrl } from "./browser-address.ts";
export function serviceOrigin(value: string | URL) {
  const url = new URL(value);
  if (
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    ) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error(
      "Use one exact HTTPS Tot service origin, or loopback HTTP, without credentials, a path, query or fragment.",
    );
  return url.origin;
}
export function browserUrl(value: unknown, blockedOrigin?: string) {
  if (value === "about:blank") return value;
  if (typeof value !== "string" || value.length > 8192)
    throw new Error("Enter an HTTP or HTTPS preview URL.");
  const url = new URL(normalizeBrowserUrl(value));
  const localHosts = ["127.0.0.1", "localhost", "[::1]"];
  const blocked = blockedOrigin ? new URL(blockedOrigin) : null;
  if (
    blocked &&
    (url.origin === blocked.origin ||
      (localHosts.includes(blocked.hostname) &&
        localHosts.includes(url.hostname) &&
        url.port === blocked.port))
  )
    throw new Error("The Tot app cannot be opened inside its own browser. Choose another address.");
  return url.href;
}
