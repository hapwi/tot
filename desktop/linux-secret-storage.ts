// Adapted from T3 Code linuxSecretStorage.ts (MIT). See T3-LICENSE.txt.
import type { StorageCapability } from "./browser-login-types.ts";

export type LinuxPasswordStore = "gnome-libsecret" | "kwallet" | "kwallet5" | "kwallet6";
const stores = new Set(["gnome-libsecret", "kwallet", "kwallet5", "kwallet6"]);
const libsecretDesktops = new Set([
  "Deepin",
  "GNOME",
  "Pantheon",
  "UKUI",
  "Unity",
  "X-Cinnamon",
  "XFCE",
]);

export function linuxPasswordStore(
  env: NodeJS.ProcessEnv,
  commandLineValue = "",
): LinuxPasswordStore | null {
  const override = env.TOT_LINUX_PASSWORD_STORE ?? commandLineValue;
  if (override) {
    if (!stores.has(override))
      throw new Error(
        "TOT_LINUX_PASSWORD_STORE and --password-store accept only gnome-libsecret, kwallet, kwallet5 or kwallet6. Plaintext storage is disabled.",
      );
    return override as LinuxPasswordStore;
  }
  for (const raw of (env.XDG_CURRENT_DESKTOP ?? "").split(":")) {
    const name = raw.trim();
    if (name === "KDE" || libsecretDesktops.has(name)) return null;
    if (name === "LXQt") break;
  }
  return "gnome-libsecret";
}

export function storageCapability(
  platform: NodeJS.Platform,
  backend: string,
  available: boolean,
): StorageCapability {
  const protectedBackend =
    platform !== "linux" ||
    ["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"].includes(backend);
  return available && protectedBackend
    ? { status: "protected", backend }
    : {
        status: "unavailable",
        backend,
        message: `${platform === "linux" ? "Unlock GNOME Keyring or KWallet" : platform === "darwin" ? "Unlock and allow access to the macOS login keychain" : "Restore operating-system credential protection"} and reopen Tot. Protected storage is locked or unavailable. Persistent browsing is disabled. Existing profile files have been preserved.`,
      };
}

/** macOS Chromium storage uses the async provider even when legacy OSCrypt is unavailable. */
export async function initializeBrowserStorage(
  platform: NodeJS.Platform,
  storage: {
    isEncryptionAvailable(): boolean;
    isAsyncEncryptionAvailable(): Promise<boolean>;
    getSelectedStorageBackend(): string;
  },
): Promise<StorageCapability> {
  const available =
    platform === "darwin"
      ? await storage.isAsyncEncryptionAvailable()
      : storage.isEncryptionAvailable();
  const backend =
    platform === "linux"
      ? storage.getSelectedStorageBackend()
      : platform === "darwin"
        ? "keychain"
        : "dpapi";
  return storageCapability(platform, backend, available);
}
