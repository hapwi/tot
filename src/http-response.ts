import { gzip } from "node:zlib";
import { promisify } from "node:util";
import type { IncomingMessage, ServerResponse } from "node:http";

const compress = promisify(gzip);
function acceptsGzip(header = "") {
  const encodings = header
    .toLowerCase()
    .split(",")
    .map((entry) => entry.trim().split(/\s*;\s*q=/));
  const choice =
    encodings.find(([name]) => name === "gzip") ?? encodings.find(([name]) => name === "*");
  return Boolean(choice && (choice[1] === undefined || Number(choice[1]) > 0));
}

/** Compress complete text responses. Streaming events and native proxy responses bypass this path. */
export async function sendResponse(
  req: IncomingMessage,
  res: ServerResponse<IncomingMessage> & { req: IncomingMessage },
  status: number,
  body: string | NonSharedBuffer,
  type = String(res.getHeader("content-type") ?? "application/octet-stream"),
) {
  const raw = Buffer.isBuffer(body) ? body : Buffer.from(body);
  let bytes = raw;
  const compressible = /^(?:text\/|application\/(?:json|javascript|wasm)|image\/svg\+xml)/.test(
    String(type),
  );
  if (raw.length >= 1024 && compressible) {
    const vary = new Set(
      String(res.getHeader("vary") ?? "")
        .split(/,\s*/)
        .filter(Boolean),
    );
    vary.add("Accept-Encoding");
    res.setHeader("vary", [...vary].join(", "));
    if (acceptsGzip(req.headers["accept-encoding"])) {
      try {
        const encoded = await compress(raw, type === "application/wasm" ? { level: 1 } : {});
        if (encoded.length < raw.length) {
          bytes = encoded;
          res.setHeader("content-encoding", "gzip");
        }
      } catch {
        /* Identity encoding remains a valid representation if compression is unavailable. */
      }
    }
  }
  if (res.destroyed) return;
  res.writeHead(status, { "content-type": type, "content-length": bytes.length });
  res.end(req.method === "HEAD" ? undefined : bytes);
}
