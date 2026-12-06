import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";

export type ProjectRecoveryClaim = {
  projectId: string;
  parentThreadId: string;
  threadId: string;
  runIds: readonly string[];
  originalTaskId: string | null;
};

export function projectRecoveryProof(secret: string, body: string) {
  return createHmac("sha256", secret).update("tot-project-limit-recovery-v1\0").update(body).digest("hex");
}

export async function checkTotProjectRecovery(claim: ProjectRecoveryClaim): Promise<boolean> {
  const gateway = process.env.TOT_CHAT_GATEWAY_URL;
  const keyFile = process.env.TOT_CHAT_GATEWAY_SECRET_FILE;
  if (!gateway || !keyFile) return false;
  const body = JSON.stringify(claim);
  const key = (await readFile(keyFile, "utf8")).trim();
  const response = await fetch(new URL("/chat/project-limit-recovery", gateway), {
    method: "POST",
    headers: { authorization: `Bearer ${projectRecoveryProof(key, body)}`, "content-type": "application/json" },
    body,
    redirect: "error",
    signal: AbortSignal.timeout(1500),
  });
  if (response.status === 503) return false;
  if (!response.ok) throw new Error(`Tot recovery authority returned HTTP ${response.status}.`);
  return (await response.json() as { allowed?: unknown }).allowed === true;
}
