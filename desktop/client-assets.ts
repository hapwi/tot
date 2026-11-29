import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { extname, join } from "node:path";
import { serviceOrigin } from "./guards.ts";
import type { Session } from "electron";

type ClientRegistration = { origin: string; directory: string; pending: Promise<boolean> };
const registrations = new WeakMap<Session, Map<string, ClientRegistration>>();

/** Repeated completion/reconnect attempts share this session's existing protocol owner. */
export function installBundledClient(
  session: Session,
  directory: string,
  origin: string,
  fetchHost: typeof fetch = fetch,
): Promise<boolean> {
  origin = serviceOrigin(origin);
  const scheme = new URL(origin).protocol.slice(0, -1);
  let entries = registrations.get(session);
  if (!entries) registrations.set(session, (entries = new Map()));
  const existing = entries.get(scheme);
  if (existing) {
    if (existing.origin !== origin || existing.directory !== directory)
      return Promise.reject(new Error("This session already serves a different Tot client."));
    return existing.pending;
  }
  let entry: ClientRegistration;
  const forget = () => {
    if (entries.get(scheme) === entry) entries.delete(scheme);
  };
  const pending = registerBundledClient(session, directory, origin, fetchHost, forget).then(
    (ready) => {
      if (!ready) forget();
      return ready;
    },
    (error) => {
      forget();
      throw error;
    },
  );
  entry = { origin, directory, pending };
  entries.set(scheme, entry);
  return pending;
}

async function registerBundledClient(
  session: Session,
  directory: string,
  origin: string,
  fetchHost: typeof fetch,
  forget: () => void,
) {
  const localClient = await bundledClient(directory, origin);
  // The host tracks main independently. Compare the single UI entry document
  // before intercepting; older installed clients fall back when their entry differs.
  const matchesHost = async () => {
    try {
      const matches = await Promise.all(
        ["/"].map(async (path) => {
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
  let registered = true;
  // Keep the real host origin so native T3 cookies, uploads and WebSockets retain their guards.
  session.protocol.handle(new URL(origin).protocol.slice(0, -1), async (request) => {
    const url = new URL(request.url);
    // Recheck on full app reloads too; a host update must not pin an old installed interface.
    if (useBundle && url.origin === origin && url.pathname === "/" && request.method === "GET") {
      useBundle = await matchesHost();
      if (!useBundle && registered) {
        registered = false;
        session.protocol.unhandle(new URL(origin).protocol.slice(0, -1));
        forget();
      }
    }
    const local = useBundle ? await localClient(request) : null;
    if (local) return local;
    const headers = new Headers(request.headers);
    // Electron omits Origin from intercepted requests. Restore Chromium's trusted initiator,
    // including foreign/opaque origins, rather than granting every request the host's origin.
    const initiator = (request as Request & { initiatorOrigin?: string }).initiatorOrigin;
    if (initiator !== undefined) headers.set("origin", initiator);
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
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; media-src 'self' https: blob:; connect-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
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
  if (!files.has("/index.html")) throw new Error("Build the Tot interface before packaging.");

  return async (request: Pick<Request, "url" | "method">): Promise<Response | null> => {
    const url = new URL(request.url);
    if (url.origin !== origin || !["GET", "HEAD"].includes(request.method)) return null;
    const legacyEntry =
      (url.pathname === "/code" || url.pathname.startsWith("/code/")) && !extname(url.pathname);
    const path = url.pathname === "/" ? "/index.html" : legacyEntry ? "/index.html" : url.pathname;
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
        "content-security-policy": shellPolicy,
        "cache-control": /^\/static\/[^/]+-[\w-]{8}\.(?:js|css|woff2|wasm)$/.test(path)
          ? "private, max-age=31536000, immutable"
          : "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "x-tot-client-source": "bundled",
      },
    });
  };
}
