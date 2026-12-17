import { shellBuildSource, writeShellBuildManifest } from "./scripts/client-build-source.ts";
import {
  cpSync,
  createReadStream,
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzip } from "node:zlib";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin, type ProxyOptions, lazyPlugins } from "vite-plus";

const root = fileURLToPath(new URL(".", import.meta.url));
const output = process.env.TOT_BUILD_DIR ? resolve(process.env.TOT_BUILD_DIR) : `${root}dist`;
const backend = `http://127.0.0.1:${process.env.TOT_PORT ?? 4317}`;

/** Vite's uncompressed modules and inline source maps are expensive over a private remote link. */
function devCompression(): Plugin {
  return {
    name: "tot-dev-compression",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        // Leave authenticated API responses, event streams and already compressed artwork alone.
        if (req.method !== "GET" || !/^\/(?:src\/|@|node_modules\/)/.test(req.url ?? "")) {
          next();
          return;
        }
        const acceptsGzip = req.headers["accept-encoding"]?.split(",").some((value) => {
          const [encoding, quality] = value
            .trim()
            .toLowerCase()
            .split(/;\s*q=/);
          return encoding === "gzip" && Number(quality ?? 1) > 0;
        });
        const end = res.end.bind(res);
        res.end = ((chunk, encoding, callback) => {
          const done = typeof encoding === "function" ? encoding : callback;
          const body =
            typeof chunk === "string"
              ? Buffer.from(chunk, typeof encoding === "string" ? encoding : "utf8")
              : chunk;
          if (
            res.headersSent ||
            res.statusCode !== 200 ||
            !body ||
            body.length < 1024 ||
            res.hasHeader("content-encoding") ||
            !/^(?:text\/(?:javascript|css)|application\/javascript)\b/.test(
              String(res.getHeader("content-type")),
            )
          )
            return end(chunk, typeof encoding === "string" ? encoding : "utf8", done);
          res.setHeader(
            "Vary",
            [res.getHeader("Vary"), "Accept-Encoding"].filter(Boolean).join(", "),
          );
          if (!acceptsGzip) return end(body, done);
          gzip(body, { level: 1 }, (error, compressed) => {
            if (res.destroyed) return;
            if (error) {
              end(body, done);
              return;
            }
            res.setHeader("Content-Encoding", "gzip");
            res.setHeader("Content-Length", compressed.length);
            end(compressed, done);
          });
          return res;
        }) as typeof res.end;
        next();
      });
    },
  };
}

// Dev only: present proxied requests as same-origin to the local Tot service,
// which accepts only its own host and origin.
const toBackend: ProxyOptions = {
  target: backend,
  changeOrigin: true,
  configure: (proxy) => {
    // Tailscale Serve's forwarding headers would make the host treat the dev page as an
    // unpaired remote device; this dev proxy speaks for the local machine instead.
    const sameOrigin = (req: {
      setHeader: (name: string, value: string) => void;
      getHeader: (name: string) => unknown;
      getHeaderNames: () => string[];
      removeHeader: (name: string) => void;
    }) => {
      if (req.getHeader("origin")) req.setHeader("origin", backend);
      for (const name of req.getHeaderNames())
        if (/^(x-forwarded-|forwarded$|tailscale-)/i.test(name)) req.removeHeader(name);
    };
    proxy.on("proxyReq", sameOrigin);
    proxy.on("proxyReqWs", sameOrigin);
  },
};

// Companion artwork stays in public/assets (shared with the backend) and is
// copied verbatim into dist/assets so /assets/... URLs work in both setups.
function companionAssets(): Plugin {
  let building = false;
  let buildSource: ReturnType<typeof shellBuildSource> | null = null;
  const files = new Set<string>();
  return {
    name: "tot-companion-assets",
    config(_, { command }) {
      building = command === "build";
    },
    buildStart() {
      if (building) buildSource = shellBuildSource(root);
      files.clear();
    },
    generateBundle() {
      const office = join(root, "node_modules/@betteroffice");
      for (const pkg of readdirSync(office)) {
        for (const path of readdirSync(join(office, pkg), { recursive: true, encoding: "utf8" })) {
          const source = join(office, pkg, path);
          if (/^(?:LICENSE|NOTICE)/i.test(path) && statSync(source).isFile()) {
            this.emitFile({ type: "asset", fileName: `licenses/betteroffice/${pkg}/${path}`, source: readFileSync(source) });
          }
        }
      }
      const pdf = join(root, "node_modules/pdfjs-dist");
      for (const directory of ["", "cmaps", "iccs", "standard_fonts", "wasm"]) {
        for (const name of readdirSync(join(pdf, directory)).filter((name) =>
          /^(LICENSE|NOTICE)(?:[_.-]|$)/i.test(name),
        )) {
          const path = directory ? `${directory}/${name}` : name;
          this.emitFile({
            type: "asset",
            fileName: `licenses/pdfjs-dist/${path}`,
            source: readFileSync(join(pdf, path)),
          });
        }
      }
    },
    writeBundle(_, bundle) {
      for (const name of Object.keys(bundle)) files.add(name);
    },
    configureServer(server) {
      server.middlewares.use("/assets", (req, res, next) => {
        const file = normalize(
          `${root}public/assets/${decodeURIComponent((req.url ?? "").split("?")[0])}`,
        );
        if (
          !file.startsWith(`${root}public/assets/`) ||
          !existsSync(file) ||
          !statSync(file).isFile()
        )
          return next();
        res.setHeader(
          "content-type",
          extname(file) === ".png" ? "image/png" : "application/octet-stream",
        );
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      if (!building || !buildSource) return;
      cpSync(`${root}LICENSE`, `${output}/LICENSE`);
      files.add("LICENSE");
      cpSync(`${root}native-viewers/src/lib/chat/LICENSE.t3`, `${output}/LICENSE.t3`);
      files.add("LICENSE.t3");
      const source = `${root}public/assets`;
      if (existsSync(source))
        cpSync(source, `${output}/assets`, {
          recursive: true,
          filter: (file) => file !== `${source}/pwa`,
        });
      if (existsSync(source))
        for (const name of readdirSync(`${output}/assets`, { recursive: true, encoding: "utf8" }))
          if (statSync(`${output}/assets/${name}`).isFile()) files.add(`assets/${name}`);
      writeShellBuildManifest(
        root,
        output,
        buildSource,
        files,
        false,
      );
    },
  };
}

export default defineConfig({
  fmt: {},
  lint: {
    jsPlugins: [
      {
        name: "vite-plus",
        specifier: "vite-plus/oxlint-plugin",
      },
    ],
    rules: {
      "vite-plus/prefer-vite-plus-imports": "error",
    },
    ignorePatterns: ["vendor/**", "out/**", "dist/**", "node_modules/**"],

  },
  root: "native-viewers",
  publicDir: false,
  plugins: lazyPlugins(() => [devCompression(), react(), companionAssets()]),
  resolve: { alias: { "@": `${root}native-viewers/src` } },
  build: { rolldownOptions: { input: [resolve(root, "native-viewers/pdf-preview.html"), resolve(root, "native-viewers/office.html")] }, outDir: output, emptyOutDir: true, assetsDir: "static", chunkSizeWarningLimit: 1000 },
  server: {
    port: 5173,
    // Let viewer development proxy the signed local host in a Tailscale browser session.
    allowedHosts: [".ts.net"],
    proxy: {
      "/api/desktop-browser/socket": { ...toBackend, ws: true },
      "/api/preview-stream": { ...toBackend, ws: true },
      "/api/device-hub": { ...toBackend, ws: true },
      "/api": toBackend,
      "/auth": toBackend,
      // Keep /code forwarding for old bookmarks; no second client is built.
      "/code": toBackend,
      "/.well-known": toBackend,
      "/oauth": toBackend,
      "/mcp": toBackend,
      "/ws": { ...toBackend, ws: true },
    },
  },
});
