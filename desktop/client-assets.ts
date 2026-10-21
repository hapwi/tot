import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { extname, join } from "node:path";
import { serviceOrigin } from "./guards.ts";
import type { Session } from "electron";

export async function installBundledClient(
  session: Session,
  directory: string,
  origin: string,
  fetchHost: typeof fetch = fetch,
) {
  origin = serviceOrigin(origin);
  const localClient = await bundledClient(directory, origin);
  // The host tracks main independently of installed clients. Compare both entry documents,
  // whose hashed imports identify their builds, using Node's network fetch before interception.
  const matchesHost = async () => {
    try {
      const matches = await Promise.all(
        ["/", "/code/"].map(async (path) => {
          const url = `${origin}${path}`;
          const [local, host] = await Promise.all([
            localClient(new Request(url)),
            fetchHost(url, {
              redirect: "error",
              cache: "no-store",
              signal: AbortSignal.timeout(5000),
            }),
          ]);
          if (!local || !host.ok) return false;
          const digest = (bytes: ArrayBuffer) =>
            createHash("sha256").update(new Uint8Array(bytes)).digest("hex");
          return digest(await local.arrayBuffer()) === digest(await host.arrayBuffer());
        }),
      );
      return matches.every(Boolean);
    } catch {
      return false;
    }
  };
  if (!(await matchesHost())) return false;
  let useBundle = true;
  // Keep the real host origin so native T3 cookies, uploads and WebSockets retain their guards.
  session.protocol.handle(new URL(origin).protocol.slice(0, -1), async (request) => {
    const url = new URL(request.url);
    // Recheck on full app reloads too; a host update must not pin an old installed interface.
    if (useBundle && url.origin === origin && url.pathname === "/" && request.mode === "navigate") {
      useBundle = await matchesHost();
      if (!useBundle) session.protocol.unhandle(new URL(origin).protocol.slice(0, -1));
    }
    const local = useBundle ? await localClient(request) : null;
    if (local) return local;
    const headers = new Headers(request.headers);
    // Electron omits Origin from intercepted requests. Restore Chromium's trusted initiator,
    // including foreign/opaque origins, rather than granting every request the host's origin.
    if (request.initiatorOrigin !== undefined) headers.set("origin", request.initiatorOrigin);
    // Electron's fetch cannot relay manual 3xx responses (it cancels them). Reject redirects
    // instead of following one in main and presenting another site's body at this trusted origin.
    return session.fetch(request, {
      headers,
      redirect: "error",
      bypassCustomProtocolHandlers: true,
    });
  });
  return true;
}

const shellPolicy =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; media-src 'self' https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const nativePolicy =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; media-src 'self' https: data: blob:; worker-src 'self' blob:; connect-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'";
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".mp3": "audio/mpeg",
  ".glb": "model/gltf-binary",
};

/** Local interface bytes under the selected host's origin retain T3's cookie and WebSocket transport. */
export async function bundledClient(directory: string, selectedOrigin: string) {
  const origin = serviceOrigin(selectedOrigin);
  const manifest: unknown = JSON.parse(await readFile(join(directory, "manifest.json"), "utf8"));
  if (
    !manifest ||
    typeof manifest !== "object" ||
    !("files" in manifest) ||
    !manifest.files ||
    typeof manifest.files !== "object" ||
    Array.isArray(manifest.files)
  )
    throw new Error("The bundled Tot client manifest is missing its files.");
  const files = new Map<string, { path: string; digest: string }>();
  for (const [name, digest] of Object.entries(manifest.files)) {
    if (
      name.startsWith("/") ||
      name.includes("\\") ||
      name.split("/").some((part) => !part || part === "." || part === "..") ||
      typeof digest !== "string" ||
      !/^[a-f0-9]{64}$/.test(digest)
    )
      throw new Error("Invalid bundled Tot client file.");
    files.set(`/${name}`, { path: join(directory, name), digest });
  }
  if (!files.has("/index.html") || !files.has("/code/index.html"))
    throw new Error("Build both the Tot interface and its pinned T3 client before packaging.");

  return async (request: Pick<Request, "url" | "method">): Promise<Response | null> => {
    const url = new URL(request.url);
    if (url.origin !== origin || !["GET", "HEAD"].includes(request.method)) return null;
    const native = url.pathname === "/code" || url.pathname.startsWith("/code/");
    const path =
      url.pathname === "/"
        ? "/index.html"
        : native && !extname(url.pathname)
          ? "/code/index.html"
          : url.pathname;
    const file = files.get(path);
    if (!file) {
      // Never mix another client's hashed chunks into this installed version.
      if (url.pathname.startsWith("/static/") || url.pathname.startsWith("/code/assets/"))
        return new Response(null, { status: 404 });
      return null;
    }
    const bytes = await readFile(file.path);
    if (createHash("sha256").update(bytes).digest("hex") !== file.digest)
      throw new Error(`The bundled Tot client file changed: ${path}`);
    return new Response(request.method === "HEAD" ? null : new Uint8Array(bytes), {
      headers: {
        "content-type": types[extname(path)] ?? "application/octet-stream",
        "content-security-policy": native ? nativePolicy : shellPolicy,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "x-tot-client-source": "bundled",
      },
    });
  };
}
