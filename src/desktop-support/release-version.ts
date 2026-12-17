export const distributionRepository = "hapwi/tot-releases";

/** Stable releases start a new version series after Tot's historical alpha builds. */
export function alphaVersion(value: unknown): number[] | null {
  return parse(value, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-alpha\.([1-9]\d*)$/);
}
export function stableVersion(value: unknown): number[] | null {
  return parse(value, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
}
function parse(value: unknown, pattern: RegExp) {
  if (typeof value !== "string") return null;
  const match = pattern.exec(value);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}
export const releaseVersion = (value: unknown) => stableVersion(value) ?? alphaVersion(value);
export const releaseFeedName = (version: string) =>
  alphaVersion(version) ? "alpha-linux.yml" : "latest-linux.yml";
export const stableTransition = (candidate: string, current: string) =>
  Boolean(stableVersion(candidate) && alphaVersion(current));
export function newerVersion(candidate: string, current: string) {
  const a = releaseVersion(candidate),
    b = releaseVersion(current);
  if (!a || !b) return false;
  if (stableTransition(candidate, current)) return true;
  if (alphaVersion(candidate) && stableVersion(current)) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}
