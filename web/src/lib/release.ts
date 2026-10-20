import type { ReleaseEvent } from "./api";

/** Only a durable backend receipt reaches here; planned, pending or failed releases are never presented as shipped. */
export function isShippedRelease(release: ReleaseEvent) {
  return (
    release.status === "shipped" &&
    Number.isFinite(Date.parse(release.shippedAt)) &&
    Boolean(release.version && release.commit)
  );
}
