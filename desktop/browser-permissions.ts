/** Match T3's working Copy buttons without granting sites clipboard reads or device access. */
export const browserPermission = (permission: string, focused: boolean) =>
  focused && permission === "clipboard-sanitized-write";
