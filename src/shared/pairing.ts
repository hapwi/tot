export interface PairedDevice {
  deviceId: string;
  instanceId: string;
  endpoint: string;
  origin: string;
  label: string;
  deviceLabel: string;
  scopes: string[];
  createdAt: number;
  /** null means trusted until explicitly revoked. Numeric values are legacy deadlines. */
  expiresAt: number | null;
  revokedAt: number | null;
  tokenHash: string;
  invitationId?: string;
}
export interface PairingGrant {
  invitationId: string;
  origin: string;
  label: string;
  scopes: string[];
  expiresAt: number;
}
export interface PairingInvitation {
  protocol: "tot-pairing-v1";
  invitationId?: string;
  endpoint: string;
  instanceId: string;
  origin: string;
  label: string;
  code: string;
  expiresAt: number;
}
export type PairingCommand =
  | { command: "grant"; origin: string; label?: string; access?: string }
  | { command: "list" }
  | { command: "revoke"; deviceId: string };
export type PairingCommandResult<C extends PairingCommand> = C extends { command: "grant" }
  ? PairingInvitation
  : C extends { command: "list" }
    ? { instanceId: string; devices: Omit<PairedDevice, "tokenHash">[] }
    : { ok: boolean };
