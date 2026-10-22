export type DownloadTicket = { name: string; url: string; size: number; digest?: string };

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
