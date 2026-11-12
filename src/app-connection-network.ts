import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { request } from "node:https";
import { Readable, Transform } from "node:stream";

const blocked = new BlockList();
const blockedV6 = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blocked.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [
  ["::", 96],
  ["::ffff:0:0", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fec0::", 10],
  ["fe80::", 10],
  ["ff00::", 8],
] as const)
  blockedV6.addSubnet(address, prefix, "ipv6");

export function publicAddress(address: string) {
  const family = isIP(address);
  return family === 4
    ? !blocked.check(address, "ipv4")
    : family === 6 && !blockedV6.check(address, "ipv6");
}
export function appHttpsUrl(value: string) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    (url.port && url.port !== "443") ||
    url.href.length > 2048
  )
    throw new Error("Use a public HTTPS address without credentials, a fragment or a custom port.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    (isIP(host) && !publicAddress(host))
  )
    throw new Error("Connections require a public HTTPS address.");
  return url;
}

/** Resolve once, reject private answers, and pin that answer for the TLS socket. No redirects. */
export const appConnectionFetch: typeof fetch = async (input, init) => {
  const incoming = new Request(input, init);
  const url = appHttpsUrl(incoming.url);
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await lookup(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some((answer) => !publicAddress(answer.address)))
    throw new Error("This service does not resolve to a public address.");
  incoming.signal.throwIfAborted();
  const bytes = ["GET", "HEAD"].includes(incoming.method)
    ? undefined
    : Buffer.from(await incoming.arrayBuffer());
  if (bytes && bytes.length > 4 * 1024 * 1024) throw new Error("Connection request is too large.");
  return new Promise<Response>((resolve, reject) => {
    const outgoing = request(
      url,
      {
        method: incoming.method,
        headers: { ...Object.fromEntries(incoming.headers), "accept-encoding": "identity" },
        signal: incoming.signal,
        lookup: (_host, options, callback) => {
          const chosen = addresses[0]!;
          if (options.all) callback(null, addresses);
          else callback(null, chosen.address, chosen.family);
        },
      },
      (response) => {
        if ((response.statusCode ?? 500) >= 300 && (response.statusCode ?? 500) < 400) {
          response.destroy();
          outgoing.destroy();
          reject(new Error("Service redirects are not supported. Use its final HTTPS endpoint."));
          return;
        }
        const headers = new Headers();
        for (const [name, value] of Object.entries(response.headers))
          if (value !== undefined)
            headers.set(name, Array.isArray(value) ? value.join(", ") : value);
        let size = 0;
        const bounded = new Transform({
          transform(chunk, _encoding, done) {
            size += chunk.length;
            done(
              size > 4 * 1024 * 1024 ? new Error("Connection response is too large.") : null,
              chunk,
            );
          },
        });
        response.on("error", (error) => bounded.destroy(error));
        bounded.on("close", () => {
          response.destroy();
          outgoing.destroy();
        });
        response.pipe(bounded);
        const status = response.statusCode ?? 502;
        resolve(
          new Response(
            [204, 205, 304].includes(status)
              ? null
              : (Readable.toWeb(bounded) as ReadableStream<Uint8Array>),
            { status, headers },
          ),
        );
        if ([204, 205, 304].includes(status)) response.resume();
      },
    );
    outgoing.setTimeout(30_000, () => outgoing.destroy(new Error("Connection timed out.")));
    outgoing.on("error", reject);
    outgoing.end(bytes);
  });
};
