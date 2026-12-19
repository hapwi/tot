import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { sendResponse } from "../src/http-response.ts";
import { sharedRead } from "../src/shared-read.ts";

test("only equivalent concurrent reads share work, including on failure", async () => {
  const read = sharedRead<number>();
  let calls = 0;
  const load = async () => ++calls;
  assert.deepEqual(await Promise.all([read("a", load), read("a", load), read("b", load)]), [1, 1, 2]);
  assert.equal(await read("a", load), 3);
  const failed = read("a", async () => { throw new Error("offline"); });
  assert.equal(read("a", load), failed);
  await assert.rejects(failed, /offline/);
  assert.equal(await read("a", load), 4);
});

test("immutable viewer assets reuse gzip bytes and validate the current representation", async () => {
  async function request(text: string, etag?: string, encoding = "gzip", immutable = true) {
    const headers = new Map<string, string>();
    if (immutable) headers.set("cache-control", "private, max-age=31536000, immutable");
    let status = 0;
    let bytes: Buffer | undefined;
    const req = { method: "GET", headers: { "accept-encoding": encoding, "if-none-match": etag } };
    const res = {
      req,
      getHeader: (key: string) => headers.get(key),
      setHeader: (key: string, value: string) => headers.set(key, value),
      writeHead: (code: number) => { status = code; },
      end: (body?: Buffer) => { bytes = body; },
    };
    await sendResponse(req as IncomingMessage, res as unknown as ServerResponse & { req: IncomingMessage },
      200, Buffer.from(text), "text/javascript");
    return { status, bytes, tag: headers.get("etag"), vary: headers.get("vary") };
  }
  const text = "viewer".repeat(512);
  const first = await request(text);
  assert.ok(first.tag);
  assert.equal(gunzipSync(first.bytes!).toString(), text);
  assert.equal((await request(text)).bytes, first.bytes);
  const valid = await request(text, first.tag);
  assert.equal(valid.status, 304);
  assert.equal(valid.bytes, undefined);
  assert.equal(valid.vary, "Accept-Encoding");
  assert.equal((await request(text + "new", first.tag)).status, 200);
  assert.equal((await request(text, undefined, "gzip;q=0")).bytes!.toString(), text);
  assert.equal((await request(text, first.tag, "gzip", false)).tag, undefined);
});
