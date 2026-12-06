import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { isRecord } from "./shared/json.ts";
import type { GitHubRoutineEventKind, RoutineEvent } from "./routine-events.ts";

const MAX_BYTES = 1024 * 1024;
const DELIVERY = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const COMMIT = /^[\da-f]{40}$/i;
const ISSUE_ACTIONS = new Set(["opened", "closed", "reopened", "edited", "labeled", "unlabeled", "assigned", "unassigned"]);
export const githubRepositoryName = /^[\w.-]+\/[\w.-]+$/;
export type SignedGitHubEvent = RoutineEvent & { kind: GitHubRoutineEventKind; bodyDigest: string };
type Admission = { status: 200 | 400 | 401 | 405 | 413 | 415 | 429 } | { event: SignedGitHubEvent };

let inflight = 0;
export async function readGitHubRoutineEvent(req: IncomingMessage, secret: () => string | null): Promise<Admission> {
  if (req.method !== "POST") return { status: 405 };
  const signature = req.headers["x-hub-signature-256"];
  if (typeof signature !== "string" || !/^sha256=[\da-f]{64}$/.test(signature) || !secret())
    return { status: 401 };
  const delivery = req.headers["x-github-delivery"];
  if (typeof delivery !== "string" || !DELIVERY.test(delivery)) return { status: 400 };
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "") ||
      (req.headers["content-encoding"] && req.headers["content-encoding"] !== "identity"))
    return { status: 415 };
  if (Number(req.headers["content-length"]) > MAX_BYTES) return { status: 413 };
  if (inflight >= 8) return { status: 429 };
  inflight += 1;
  const timeout = setTimeout(() => req.destroy(), 5_000).unref();
  try {
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      length += chunk.length;
      if (length > MAX_BYTES) return { status: 413 };
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks, length);
    const key = secret();
    if (!key || !timingSafeEqual(Buffer.from(signature.slice(7), "hex"), createHmac("sha256", key).update(raw).digest()))
      return { status: 401 };
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    } catch {
      return { status: 400 };
    }
    if (!isRecord(body)) return { status: 400 };
    const kind = req.headers["x-github-event"];
    if (kind !== "push" && kind !== "issues") return { status: 200 };
    const repository = isRecord(body.repository) ? body.repository.full_name : undefined;
    if (typeof repository !== "string" || repository.length > 200 || !githubRepositoryName.test(repository))
      return { status: 400 };
    const base = {
      id: `github:delivery:${delivery.toLowerCase()}`,
      bodyDigest: createHash("sha256").update(raw).digest("hex"),
      repository: repository.toLowerCase(),
    };
    if (kind === "push") {
      const { ref, before, after, created, deleted, forced } = body;
      if (typeof ref !== "string" || typeof before !== "string" || typeof after !== "string" ||
          !COMMIT.test(before) || !COMMIT.test(after) || typeof created !== "boolean" ||
          typeof deleted !== "boolean" || typeof forced !== "boolean" || "issue" in body || "action" in body)
        return { status: 400 };
      if (!ref.startsWith("refs/heads/")) return { status: 200 };
      const branch = ref.slice(11);
      if (!branch || branch.length > 200) return { status: 400 };
      return { event: { ...base, kind: "github-push", branch, data: { before, after, created, deleted, forced } } };
    }
    const { action, issue } = body;
    if (typeof action !== "string" || !isRecord(issue) ||
        typeof issue.number !== "number" || !Number.isSafeInteger(issue.number) || issue.number < 1 ||
        "ref" in body || "comment" in body || "pull_request" in issue || (issue.state !== "open" && issue.state !== "closed"))
      return { status: 400 };
    if (!ISSUE_ACTIONS.has(action)) return { status: 200 };
    return { event: { ...base, kind: "github-issues", data: { action, number: issue.number, state: issue.state } } };
  } finally {
    clearTimeout(timeout);
    inflight -= 1;
  }
}
