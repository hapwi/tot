// @effect-diagnostics nodeBuiltinImport:off
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";

export interface TotFactAttachment {
  readonly type: string;
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}
export interface TotFactClaim {
  readonly threadId: string;
  readonly messageId: string;
  readonly text: string;
  readonly attachments?: ReadonlyArray<TotFactAttachment>;
  readonly role?: "assistant" | "user";
  readonly context?: { readonly version: 1; readonly records: ReadonlyArray<unknown> };
  readonly visual?: unknown;
}

// Only Tot's service holds the gateway key, so a browser session cannot author facts.
export function totFactProof(claim: TotFactClaim, secret: string): string {
  return createHmac("sha256", secret)
    .update(
      JSON.stringify([
        "tot-fact-v1",
        claim.threadId,
        claim.messageId,
        createHash("sha256").update(claim.text).digest("hex"),
        ...(claim.attachments?.length
          ? [
              createHash("sha256")
                .update(
                  JSON.stringify(
                    claim.attachments.map((a) => [a.type, a.id, a.name, a.mimeType, a.sizeBytes]),
                  ),
                )
                .digest("hex"),
            ]
          : []),
        ...(claim.role === "user" ? ["user"] : []),
        ...(claim.context ? [createHash("sha256").update(JSON.stringify(claim.context)).digest("hex")] : []),
        ...(claim.visual === undefined
          ? []
          : [["visual", createHash("sha256").update(JSON.stringify(claim.visual)).digest("hex")]]),
      ]),
    )
    .digest("base64url");
}

export function verifyTotFactProof(claim: TotFactClaim, proof: string): boolean {
  const file = process.env.TOT_CHAT_GATEWAY_SECRET_FILE;
  if (!file) return false;
  const expected = Buffer.from(totFactProof(claim, readFileSync(file, "utf8").trim()));
  const actual = Buffer.from(proof);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
