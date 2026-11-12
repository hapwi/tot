/** Match T3's working Copy buttons without granting sites clipboard reads or device access. */
export const browserPermission = (permission: string, focused: boolean) =>
  focused && permission === "clipboard-sanitized-write";

const mainWindowPermissions = new Set([
  "notifications",
  "clipboard-sanitized-write",
  "fullscreen",
  "media",
]);

/** The desktop window may notify, enter fullscreen, use media, and write sanitized clipboard text. */
export const mainWindowPermission = (permission: string): boolean =>
  mainWindowPermissions.has(permission);
