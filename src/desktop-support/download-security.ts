export type DownloadTicket = { name: string; url: string; size: number; digest?: string };

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

function httpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.host) return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * True for an http(s) download whose host is an app origin.
 * localhost, 127.0.0.1 and [::1] match each other only on the same port.
 * A session partition id is not an origin and cannot allow a download.
 */
export function downloadAllowed(url: string, appOrigins: readonly string[]): boolean {
  const download = httpUrl(url);
  if (!download) return false;
  return appOrigins.some((origin) => {
    const app = httpUrl(origin);
    if (!app) return false;
    if (download.host === app.host) return true;
    return (
      download.port === app.port &&
      loopbackHosts.has(download.hostname) &&
      loopbackHosts.has(app.hostname)
    );
  });
}

/** Only GitHub's release CDN receives binary requests; host cookies never go there. */
export function releaseDownloadUrl(value: unknown): URL {
  if (typeof value !== "string") throw new Error("Missing direct release download URL.");
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !["release-assets.githubusercontent.com", "objects.githubusercontent.com"].includes(
      url.hostname,
    )
  )
    throw new Error("The release download URL is not a GitHub release asset.");
  return url;
}
