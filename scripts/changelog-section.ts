/** The notes for exactly one version: its own heading, or Unreleased when its Candidate names that version. */
export function changelogSection(changelog: string, version: string): string | undefined {
  const sections = changelog.replace(/\r\n?/g, "\n").split(/^## /m).slice(1);
  let pending: string | undefined;
  for (const section of sections) {
    const newline = section.indexOf("\n");
    const heading = (newline < 0 ? section : section.slice(0, newline)).trim();
    const body = newline < 0 ? "" : section.slice(newline + 1);
    const own = heading.split(/\s+/)[0] === version;
    const candidate =
      heading === "Unreleased" && /^Candidate: *(\S+) *$/m.exec(body)?.[1] === version;
    const notes = body.replace(/^Candidate:.*\n?/m, "").trim() || undefined;
    if (own) return notes;
    if (candidate) pending = notes;
  }
  return pending;
}
