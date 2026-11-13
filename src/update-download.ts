import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

/** Give up only when a download stops receiving bytes, matching Checker's one-minute stall limit. */
export const downloadStallMs = 60_000;

export class DownloadBodyError extends Error {
  readonly reason: "oversized" | "truncated";
  constructor(reason: "oversized" | "truncated") {
    super(
      reason === "oversized"
        ? "The release download exceeds its recorded size."
        : "The release download was cut short.",
    );
    this.reason = reason;
  }
}

/** Write a release body once, hashing it as the bytes land. */
export async function writeHashedBody(
  body: ReadableStream<Uint8Array>,
  destination: string,
  options: {
    limit: number;
    expectedSize?: number;
    flags?: "w" | "wx";
    onChunk?: (received: number) => void;
  },
): Promise<string> {
  const hash = createHash("sha256");
  let size = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > options.limit) return done(new DownloadBodyError("oversized"));
      hash.update(chunk);
      options.onChunk?.(size);
      done(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(body as never),
    counter,
    createWriteStream(destination, { flags: options.flags ?? "w", mode: 0o600 }),
  );
  if (options.expectedSize !== undefined && size !== options.expectedSize)
    throw new DownloadBodyError("truncated");
  return hash.digest("hex");
}
