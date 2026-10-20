// Isolated UI fixture. No Tot service, T3 connection or proxy is used.
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { nativeComposerComponents } from "../test/fixtures/native-composer-components.ts";
import { nativeComposerBoundary } from "../test/fixtures/native-composer-boundary.ts";
import { nativeWebExtensions } from "./source-build.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
// Replay a saved pre-fix patch through the same isolated boundary.
const patch = process.env.TOT_QUESTION_PREVIEW_PATCH
  ? readFileSync(process.env.TOT_QUESTION_PREVIEW_PATCH, "utf8")
  : undefined;
let nativeSource: string | undefined;
if (process.env.TOT_NATIVE_PREVIEW_DEPS) {
  nativeSource = await mkdtemp(join(tmpdir(), "tot-question-native-"));
  for (const archive of ["upstream-source.tar.gz", "upstream-web-source.tar.gz"])
    execFileSync("tar", ["-xzf", join(root, "vendor/tot-chat", archive), "-C", nativeSource]);
  execFileSync(
    "patch",
    ["--batch", "--silent", "-p1", "-i", join(root, "vendor/tot-chat/web-client.patch")],
    { cwd: nativeSource },
  );
  mkdirSync(join(nativeSource, "apps/web/src/tot"), { recursive: true });
  for (const name of nativeWebExtensions)
    writeFileSync(
      join(nativeSource, "apps/web/src/tot", name),
      readFileSync(join(root, "vendor/tot-chat/web", name)),
    );
  for (const location of ["", "apps/web"])
    symlinkSync(
      join(process.env.TOT_NATIVE_PREVIEW_DEPS, location, "node_modules"),
      join(nativeSource, location, "node_modules"),
    );
  writeFileSync(
    join(nativeSource, "apps/web/src/index.css"),
    readFileSync(join(nativeSource, "apps/web/src/index.css"), "utf8") +
      `\n@source "${nativeSource}/apps/web/src";\n@source "${root}test/fixtures";\n@source "${root}web/src";\n`,
  );
}
const port = Number(process.env.TOT_QUESTION_PREVIEW_PORT ?? 5187);
const server = await createServer({
  define: { "import.meta.env.VITE_TOT_CHAT": '"1"' },
  configFile: false,
  root,
  cacheDir: await mkdtemp(join(tmpdir(), "tot-question-preview-")),
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "isolated-question-preview",
      resolveId(id) {
        if (
          id === "virtual:native-composer-boundary" ||
          id === `${root}test/fixtures/native-composer-boundary.generated.tsx`
        )
          return `${root}test/fixtures/native-composer-boundary.generated.tsx`;
      },
      load(id) {
        if (id === `${root}test/fixtures/native-composer-boundary.generated.tsx`)
          return (
            nativeSource
              ? nativeComposerComponents(root, nativeSource, patch)
              : nativeComposerBoundary(root, patch)
          ).replaceAll("import.meta.env.VITE_TOT_CHAT", '"1"');
      },
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (/^\/(api|auth|pairing)(\/|$)/.test(req.url ?? "")) {
            res.writeHead(503);
            res.end("No live service in this fixture.");
            return;
          }
          if (req.url?.split("?")[0] !== "/") return next();
          void server
            .transformIndexHtml(
              "/",
              '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"><title>Isolated worker questions</title></head><body><div id="root"></div><script type="module" src="/test/fixtures/worker-questions.tsx"></script></body></html>',
            )
            .then((html) => {
              res.setHeader("Content-Type", "text/html");
              res.end(html);
            });
        });
      },
    },
  ],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      "@": `${root}web/src`,
      "@tot": `${root}web/src`,
      ...(nativeSource
        ? {
            "~": `${nativeSource}/apps/web/src`,
            "virtual:native-style.css": `${nativeSource}/apps/web/src/index.css`,
          }
        : { "virtual:native-style.css": `${root}web/src/index.css` }),
    },
  },
  server: {
    host: "127.0.0.1",
    port,
    strictPort: true,
    fs: {
      allow: [
        root,
        realpathSync(join(root, "node_modules")),
        ...(nativeSource ? [nativeSource, process.env.TOT_NATIVE_PREVIEW_DEPS!] : []),
      ],
    },
  },
});
await server.listen();
console.log(`Synthetic worker questions only. http://127.0.0.1:${port}`);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, async () => {
    await server.close();
    process.exit(0);
  });
