import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { resolve, join } from "node:path";
import { mkdir, mkdtemp, writeFile, rm, realpath } from "node:fs/promises";
import { pluginFixture } from "../test/fixtures/provider-plugins.ts";

const fixture = await pluginFixture();
const root = resolve(import.meta.dirname, "..");
await mkdir(join(root, ".tot"), { recursive: true });
const ui = await mkdtemp(join(root, ".tot/provider-plugin-ui-"));
const entry = ui.slice(root.length) + "/fixture.tsx";
await writeFile(
  join(ui, "fixture.tsx"),
  `import React from 'react';import{createRoot}from'react-dom/client';import{ProviderPlugins}from'/web/src/components/provider-plugins.tsx';import'/web/src/index.css';createRoot(document.getElementById('root')).render(<main className="mx-auto max-w-2xl p-6"><h1 className="text-lg font-medium">Provider Settings fixture</h1><p className="my-3 text-xs text-muted-foreground">Disposable profile. Native CLI responses are controlled fixtures. No service connection.</p><ProviderPlugins instanceId="fixture" local={!location.search.includes('remote')}/></main>);`,
);
const server = await createServer({
  configFile: false,
  root,
  publicDir: false,
  cacheDir: resolve(fixture.home, "vite-cache"),
  plugins: [
    react(),
    tailwind(),
    {
      name: "provider-plugins-fixture",
      configureServer(vite) {
        vite.middlewares.use(async (req, res, next) => {
          const url = new URL(req.url ?? "/", "http://localhost");
          try {
            if (
              url.pathname === "/api/provider-plugins" ||
              url.pathname === "/api/provider-plugins/action"
            ) {
              let result;
              if (req.method === "POST") {
                let body = "";
                for await (const chunk of req) body += chunk;
                const input = JSON.parse(body);
                await new Promise((resolve) => setTimeout(resolve, 350));
                if (url.searchParams.has("fail")) throw new Error("Fixture native failure");
                result = await fixture.manager.change(input, true);
              } else
                result = await fixture.manager.list("fixture", url.searchParams.has("discover"));
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(result));
              return;
            }
            if (url.pathname === "/") {
              const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tot provider plugins fixture</title></head><body><div id="root"></div><script type="module" src="${entry}"></script></body></html>`;
              res.setHeader("content-type", "text/html");
              res.end(await vite.transformIndexHtml("/", html));
              return;
            }
          } catch (error) {
            res.statusCode = Number((error as { status?: number }).status) || 500;
            res.setHeader("content-type", "application/json");
            res.end(
              JSON.stringify({ error: error instanceof Error ? error.message : "Fixture failure" }),
            );
            return;
          }
          next();
        });
      },
    },
  ],
  resolve: { alias: { "@": resolve(root, "web/src") } },
  server: {
    fs: { allow: [root, await realpath(join(root, "node_modules"))] },
    host: "127.0.0.1",
    port: Number(process.env.TOT_PLUGIN_FIXTURE_PORT || 4399),
    strictPort: true,
  },
});
await server.listen();
console.log("Provider Settings fixture http://127.0.0.1:" + server.config.server.port);
async function stop() {
  await server.close();
  await fixture.cleanup();
  await rm(ui, { recursive: true, force: true });
  process.exit(0);
}
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
