import { createHash } from "node:crypto";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import type { IncomingMessage, ServerResponse } from "node:http";

const compress = promisify(gzip);
// Only the viewer asset route passes immutable bytes. Bound retained output
// independently from the response size and never cache personalized state.
const assetCache = new Map<string, NonSharedBuffer>();
const MAX_ASSET_BYTES = 8 * 1024 * 1024;
let retained = 0;
function rememberAsset(key: string, bytes: NonSharedBuffer) {
  if (bytes.length > MAX_ASSET_BYTES || assetCache.has(key)) return;
  for (const [old, value] of assetCache) {
    if (retained + bytes.length <= MAX_ASSET_BYTES && assetCache.size < 64) break;
    retained -= value.length;
    assetCache.delete(old);
  }
  assetCache.set(key, bytes);
  retained += bytes.length;
}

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
  const immutable = status === 200 && Buffer.isBuffer(body) &&
    res.getHeader("cache-control") === "private, max-age=31536000, immutable";
  const tag = immutable ? `W/"${createHash("sha256").update(raw).digest("base64url")}"` : undefined;
  if (tag) res.setHeader("etag", tag);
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
  }
  if (tag && (req.method === "GET" || req.method === "HEAD") &&
      req.headers["if-none-match"]?.split(",").some(item =>
        item.trim() === "*" || item.trim().replace(/^W\//, "") === tag.slice(2))) {
    res.writeHead(304);
    res.end();
    return;
  }
  if (raw.length >= 1024 && compressible) {
    if (acceptsGzip(req.headers["accept-encoding"])) {
      try {
        const cached = tag && assetCache.get(tag);
        const encoded = cached || await compress(raw, type.startsWith("application/wasm") ? { level: 1 } : {});
        if (tag && !cached && encoded.length < raw.length) rememberAsset(tag, encoded);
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
