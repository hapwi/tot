const names: Record<string, string> = {
  codex: "Codex",
  claudeAgent: "Claude",
  claudeagent: "Claude",
  grok: "Grok",
  cursor: "Cursor",
  opencode: "OpenCode",
  pi: "Pi",
  muse: "Muse",
  antigravity: "Antigravity",
};

/** Readable provider name for labels; falls back to T3's driver kind. */
export const providerLabel = (driverKind?: string | null) =>
  (driverKind && names[driverKind]) || driverKind || "Unknown provider";
