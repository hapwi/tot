import { newerVersion, releaseVersion } from "./release-version.ts";
import type { HostUpdateStatus } from "../src/shared/host-update.ts";

export type DownloadStage =
  | "authorizing"
  | "downloading"
  | "downloading-changes"
  | "verifying"
  | "unpacking"
  | "preparing";
export type UpdateState = {
  hostUpdate?: HostUpdateStatus;
  currentVersion: string;
  phase: "idle" | "checking" | "current" | "available" | "downloading" | "ready" | "error";
  mode: "automatic" | "download";
  /** Stable releases are the default; retain legacy alpha update support. */
  track: "alpha" | "stable";
  version?: string;
  releaseUrl?: string;
  progress?: number;
  downloadStage?: DownloadStage;
  /**
   * Set from the moment Install is pressed until Tot quits, so the update control shows what is
   * happening instead of waiting silently: saving work, finishing the unpack, then restarting.
   */
  installStage?: "saving" | "preparing" | "restarting";
  /** Why this install cannot update itself and opens the release page instead. */
  manualReason?: string;
  /** Bullets from the matching GitHub release, already reduced to bounded plain text. */
  notes?: { items: string[]; more: number };
  releases?: { version: string; notes?: { items: string[]; more: number } }[];
  /** When the host last answered a check, in epoch milliseconds. */
  checkedAt?: number;
  /** When a check the user asked for found this app current, so the header can say so briefly. */
  confirmedCurrentAt?: number;
  error?: string;
  errorContext?: "check" | "download" | "install";
};
const NOTE_LIMIT = 40;
const NOTE_LENGTH = 1200;
const NOTE_TOTAL = 12000;
/** A full changelog keeps only the offered version's section; other versions' bullets never appear. */
function offeredSection(body: string, version: string): string | undefined {
  const sections = body.split(/^## /m);
  if (sections.length < 2) return body;
  let pending: string | undefined;
  for (const section of sections.slice(1)) {
    const newline = section.indexOf("\n");
    const heading = (newline < 0 ? section : section.slice(0, newline)).trim();
    const rest = newline < 0 ? "" : section.slice(newline + 1);
    if (heading.split(/\s+/)[0] === version) return rest;
    if (heading === "Unreleased" && /^Candidate: *(\S+) *$/m.exec(rest)?.[1] === version)
      pending = rest;
  }
  return pending;
}
/** Only the release's own bullet lines survive; links, markup and control characters never reach the UI. */
export function releaseNotes(value: unknown, version?: string): UpdateState["notes"] {
  if (typeof value !== "string") return undefined;
  const body = value.slice(0, 20000).replace(/\r\n?/g, "\n");
  const scoped = version ? offeredSection(body, version) : body;
  if (!scoped) return undefined;
  const items: string[] = [];
  let total = 0;
  let more = 0;
  const plain = scoped.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  for (const line of plain.split("\n")) {
    const bullet = /^ {0,3}[-*] +(.+)$/.exec(line);
    if (!bullet) continue;
    let text = bullet[1]
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]*>/g, "")
      .replace(/[`*_]/g, "")
      // eslint-disable-next-line no-control-regex -- strips control and bidirectional override characters from release notes
      .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;
    if (text.length > NOTE_LENGTH) {
      const cut = text.slice(0, NOTE_LENGTH - 1);
      const space = cut.lastIndexOf(" ");
      text = `${(space > NOTE_LENGTH / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
    }
    if (more || items.length >= NOTE_LIMIT || total + text.length > NOTE_TOTAL) more++;
    else {
      items.push(text);
      total += text.length;
    }
  }
  return items.length ? { items, more } : undefined;
}
export function updateReleaseNotes(
  value: unknown,
  current: string,
  target: string,
  notes: unknown,
): NonNullable<UpdateState["releases"]> {
  const groups = new Map<string, { version: string; notes: UpdateState["notes"] }>();
  groups.set(target, { version: target, notes: releaseNotes(notes, target) });
  if (Array.isArray(value))
    for (const item of value) {
      if (
        !item ||
        typeof item !== "object" ||
        !releaseVersion(item.version) ||
        !newerVersion(item.version, current) ||
        newerVersion(item.version, target)
      )
        continue;
      groups.set(item.version, {
        version: item.version,
        notes: releaseNotes(item.notes, item.version) ?? groups.get(item.version)?.notes,
      });
    }
  return [...groups.values()].sort((a, b) => (newerVersion(a.version, b.version) ? -1 : 1));
}
/** Background checks reuse a recent answer so focus and polling never hammer the host or GitHub. */
export const BACKGROUND_CHECK_MIN_AGE_MS = 10 * 60 * 1000;
