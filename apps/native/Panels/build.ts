import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { rolldown } from "rolldown";
import { nativeThemes } from "./theme-colors.ts";

const destination = process.argv[2];
for (const [entry, name] of Object.entries({
  draft: "TotDraft",
  limits: "TotLimits",
  orb: "TotOrb",
  thread: "TotThread",
})) {
  const bundle = await rolldown({ input: resolve(import.meta.dirname, entry + ".ts") });
  try {
    await bundle.write({ format: "iife", name, file: resolve(destination, entry + ".js") });
  } finally {
    await bundle.close();
  }
}
await writeFile(resolve(destination, "themes.json"), JSON.stringify(nativeThemes));
