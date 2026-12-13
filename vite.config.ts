import { runtimeSource } from "./scripts/source-build.ts";
import { shellBuildSource, writeShellBuildManifest } from "./scripts/client-build-source.ts";
import {
  cpSync,
  createReadStream,
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzip } from "node:zlib";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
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
      server.middlewares.use("/push-worker.js", (_req, res) => {
        res.setHeader("content-type", "text/javascript; charset=utf-8");
        res.setHeader("cache-control", "no-store");
        res.end(runtimeSource(readFileSync(`${root}public/push-worker.ts`, "utf8")));
      });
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
      cpSync(`${root}web/src/lib/chat/LICENSE.t3`, `${output}/LICENSE.t3`);
      files.add("LICENSE.t3");
      cpSync(`${root}web/manifest.webmanifest`, `${output}/manifest.webmanifest`);
      writeFileSync(
        `${output}/push-worker.js`,
        runtimeSource(readFileSync(`${root}public/push-worker.ts`, "utf8")),
      );
      cpSync(`${root}public/assets/pwa/tot-v4-180.png`, `${output}/apple-touch-icon.png`);
      cpSync(
        `${root}public/assets/pwa/tot-v4-180.png`,
        `${output}/apple-touch-icon-precomposed.png`,
      );
      const manifest = JSON.parse(readFileSync(`${root}web/manifest.webmanifest`, "utf8"));
      writeFileSync(
        `${output}/manifest-light.webmanifest`,
        JSON.stringify(
          { ...manifest, background_color: "#f6f6f6", theme_color: "#f6f6f6" },
          null,
          2,
        ) + "\n",
      );
      writeFileSync(
        `${output}/theme-init.js`,
        runtimeSource(readFileSync(`${root}src/theme-init.ts`, "utf8")),
      );
      const source = `${root}public/assets`;
      if (existsSync(source)) cpSync(source, `${output}/assets`, { recursive: true });
      for (const name of [
        "manifest.webmanifest",
        "manifest-light.webmanifest",
        "push-worker.js",
        "theme-init.js",
        "apple-touch-icon.png",
        "apple-touch-icon-precomposed.png",
      ])
        files.add(name);
      if (existsSync(source))
        for (const name of readdirSync(source, { recursive: true, encoding: "utf8" }))
          if (statSync(`${source}/${name}`).isFile()) files.add(`assets/${name}`);
      writeShellBuildManifest(
        root,
        output,
        buildSource,
        files,
        process.env.VITE_TOT_HOSTED === "1",
      );
    },
  };
}

export default defineConfig({
  fmt: {},
  lint: {
    jsPlugins: [
      "@shadcn/lint",
      {
        name: "vite-plus",
        specifier: "vite-plus/oxlint-plugin",
      },
    ],
    rules: {
      "shadcn/no-unknown-classes": "error",
      "shadcn/require-static-classes": "error",
      "vite-plus/prefer-vite-plus-imports": "error",
    },
    ignorePatterns: ["vendor/**", "out/**", "dist/**", "node_modules/**"],
    settings: {
      shadcn: {
        ui: "@/components/ui",
        theme: "web/src/index.css",
      },
    },
  },
  define: {
    __TOT_HOSTED__: process.env.VITE_TOT_HOSTED === "1",
    __TOT_CLIENT_VERSION__: JSON.stringify(
      JSON.parse(readFileSync(`${root}package.json`, "utf8")).version,
    ),
  },
  root: "web",
  publicDir: false,
  plugins: lazyPlugins(() => [devCompression(), react(), tailwindcss(), companionAssets()]),
  resolve: { alias: { "@": `${root}web/src` } },
  build: { rolldownOptions: { input: [resolve(root, "web/index.html"), resolve(root, "web/office.html")] }, outDir: output, emptyOutDir: false, assetsDir: "static", chunkSizeWarningLimit: 1000 },
  server: {
    port: 5173,
    // Lets a Tailscale Serve HTTPS address reach the dev server; the native chat needs a secure context.
    allowedHosts: [".ts.net"],
    proxy: {
      "/api/desktop-browser/socket": { ...toBackend, ws: true },
      "/api/preview-stream": { ...toBackend, ws: true },
      "/api/device-hub": { ...toBackend, ws: true },
      "/api": toBackend,
      "/auth": toBackend,
      "/theme-init.js": toBackend,
      // Tot's direct conversation uses the existing authenticated backend routes.
      // Keep /code forwarding for old bookmarks; no second client is built.
      "/code": toBackend,
      "/.well-known": toBackend,
      "/oauth": toBackend,
      "/mcp": toBackend,
      "/ws": { ...toBackend, ws: true },
    },
  },
});
