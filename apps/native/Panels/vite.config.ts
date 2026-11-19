import { resolve } from "node:path";
import { rolldown } from "rolldown";
import { defineConfig } from "vite";
import { nativeThemes } from "./theme-colors";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";

const repo = resolve(import.meta.dirname, "../../..");
export default defineConfig({
  root: repo,
  publicDir: false,
  cacheDir: process.env.TOT_IOS_VITE_CACHE || resolve(repo, ".tot/ios-vite"),
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    __TOT_HOSTED__: false,
    __TOT_CLIENT_VERSION__: JSON.stringify("iOS"),
  },
  resolve: { alias: { "@": resolve(repo, "web/src") } },
  plugins: [
    react(),
    tailwind(),
    {
      name: "swiftui-theme-colors",
      async generateBundle() {
        for (const [entry, name] of [
          ["draft", "TotDraft"],
          ["limits", "TotLimits"],
          ["orb", "TotOrb"],
          ["thread", "TotThread"],
        ] as const) {
          const source = await rolldown({ input: resolve(import.meta.dirname, entry + ".ts") });
          try {
            const { output } = await source.generate({ format: "iife", name });
            this.emitFile({ type: "asset", fileName: entry + ".js", source: output[0].code });
          } finally {
            await source.close();
          }
        }
        this.emitFile({
          type: "asset",
          fileName: "themes.json",
          source: JSON.stringify(nativeThemes),
        });
      },
    },
  ],
  build: {
    // Classic scripts work on a private WebKit scheme without module CORS exceptions.
    lib: {
      entry: resolve(import.meta.dirname, "index.tsx"),
      name: "TotPanels",
      formats: ["iife"],
      fileName: () => "panel.js",
      cssFileName: "panel",
    },
    target: "safari18",
    license: { fileName: "licenses.md" },
  },
});
