import type { PairingInvitation } from "../src/shared/pairing.ts";

/** Credentials stay in the fragment, which browsers do not send to the host. */
export function pairingLink(invitation: PairingInvitation) {
  const url = new URL(invitation.origin);
  url.hash = `tot-pair=${encodeURIComponent(JSON.stringify(invitation))}`;
  return url.href;
}

export function readPairingLink(value: string): PairingInvitation {
  if (value.length > 8192) throw new Error("Paste a Tot pairing link.");
  const url = new URL(value.trim());
  const encoded = new URLSearchParams(url.hash.slice(1)).get("tot-pair");
  if (!encoded) throw new Error("Paste the pairing link from your Tot host.");
  const invitation: PairingInvitation = JSON.parse(encoded);
  if (
    !invitation ||
    typeof invitation !== "object" ||
    invitation.protocol !== "tot-pairing-v1" ||
    typeof invitation.endpoint !== "string" ||
    typeof invitation.instanceId !== "string" ||
    !invitation.instanceId ||
    typeof invitation.code !== "string" ||
    !/^[\w-]{43}$/.test(invitation.code) ||
    !Number.isFinite(invitation.expiresAt) ||
    invitation.expiresAt <= Date.now() ||
    invitation.origin !== url.origin ||
    url.pathname !== "/" ||
    url.search ||
    url.username ||
    url.password
  )
    throw new Error("This pairing link is invalid or expired. Create a new one on your host.");
  return invitation;
}
