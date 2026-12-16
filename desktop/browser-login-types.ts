export type CookieImportFailure =
  | "sourceCheckUnavailable"
  | "browserRunning"
  | "permissionDenied"
  | "needsFullDiskAccess"
  | "keyringUnavailable"
  | "browserKeyMissing"
  | "unsupportedEncryption"
  | "readFailed"
  | "invalidSource"
  | "storageUnavailable"
  | "writeFailed";

export const importFailureMessage: Record<CookieImportFailure, string> = {
  sourceCheckUnavailable:
    "Tot could not verify the source browser's lock. Firefox imports with an existing lock file need a working /usr/bin/python3 lock probe. Sign in directly in Tot if that probe is unavailable.",
  browserRunning: "Quit the source browser completely, then refresh and try again.",
  permissionDenied: "Allow access in the operating system prompt, then try again.",
  needsFullDiskAccess:
    "Give Tot Full Disk Access in macOS System Settings, reopen Tot if required, then refresh. You can revoke access after import.",
  keyringUnavailable:
    "Unlock the source browser's keyring. Linux Chromium import needs secret-tool and a Secret Service key. KWallet-only source keys cannot be read by this build.",
  browserKeyMissing:
    "Your keyring is unlocked, but it no longer holds this browser's cookie key, so its saved sign-ins can't be read by any app. Open that browser, sign in to the sites you need, quit it, then import again. Or sign in directly in Tot.",
  unsupportedEncryption:
    "This browser uses encryption this build cannot import. Sign in directly in Tot instead.",
  readFailed:
    "The cookie store could not be read. Quit the source browser, check file permissions, then refresh.",
  invalidSource:
    "The selected browser profile is no longer available. Refresh and choose it again.",
  storageUnavailable:
    "Unlock the desktop keyring and reopen Tot before importing. Tot will not store logins with plaintext protection.",
  writeFailed:
    "Tot could not persist all imported cookies. Check disk space and profile permissions before retrying.",
};

/** Cookie scope is a hostname, not a port, path, username, or arbitrary suffix. */
export function browserImportHost(input: string): string | null {
  if (typeof input !== "string" || !input.trim() || input.length > 2048) return null;
  const text = input.trim();
  try {
    const url = new URL(text.includes("://") ? text : `https://${text}`);
    if (url.protocol !== "https:" || url.username || url.password || !url.hostname) return null;
    return url.hostname.toLowerCase();
  } catch {
    return null;
  }
}

export type BrowserImportSource = {
  id: string;
  name: string;
  profiles: { id: string; name: string }[];
  unavailable?: CookieImportFailure;
};
export type CookieImportCounts = {
  site?: string;
  imported: number;
  skipped: number;
  failed: number;
  persisted: boolean;
  warnings: CookieImportFailure[];
};
export type CookieImportState =
  | { status: "idle" }
  | { status: "reading"; operationId: string }
  | { status: "writing"; operationId: string; processed: number; total: number }
  | { status: "complete" | "cancelled"; operationId: string; result: CookieImportCounts }
  | {
      status: "failed";
      operationId: string;
      reason: CookieImportFailure;
      result: CookieImportCounts;
    };

export type StorageCapability =
  | { status: "protected"; backend: string }
  | { status: "unavailable"; backend: string; message: string };
export type BrowserLoginStatus = {
  profile: "Tot on this device";
  partition: "persist:tot-project-preview";
  storage: StorageCapability;
  passkeys?: { status: "system" | "touch-id" | "unavailable"; message: string };
  import: CookieImportState;
};
export type BrowserLoginRequest =
  | { type: "status" }
  | { type: "sources" }
  | { type: "import"; sourceId: string; profileId: string; operationId: string }
  | { type: "import-site"; sourceId: string; profileId: string; operationId: string; site: string }
  | { type: "cancel"; operationId: string }
  | { type: "safari-permission" };
