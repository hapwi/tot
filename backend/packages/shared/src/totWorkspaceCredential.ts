import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

// Only the host may unwrap the native delegation credential behind a managed owner's gateway.
const key = (secret: string) =>
  createHash("sha256").update("tot-workspace-credential\0").update(secret).digest();
export function sealWorkspaceCredential(secret: string, header: string) {
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key(secret), iv);
  const bytes = Buffer.concat([cipher.update(header, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString("base64url");
}
export function openWorkspaceCredential(secret: string, sealed: string) {
  const bytes = Buffer.from(sealed, "base64url");
  const cipher = createDecipheriv("aes-256-gcm", key(secret), bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8");
}
