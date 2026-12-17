import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { rolldown } from "vite/rolldown";
import { brandIcons } from "../../../native-viewers/src/lib/brand-icons.ts";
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

// Use the desktop marks as the single source for the named, appearance-aware native assets.
const catalog = await mkdtemp(resolve(destination, "BrandMarks-"));
const info = { author: "Tot", version: 1 };
const catalogFiles = ["Contents.json"];
await writeFile(resolve(catalog, "Contents.json"), JSON.stringify({ info }));
for (const [name, brand] of Object.entries(brandIcons)) {
  const imageset = name + ".imageset";
  const directory = resolve(catalog, imageset);
  catalogFiles.push(imageset + "/Contents.json");
  await mkdir(directory);
  const images = [];
  for (const mode of ["light", "dark"] as const) {
    const filename = mode + ".svg";
    catalogFiles.push(imageset + "/" + filename);
    const paths = brand.paths.map((d) => `<path d="${d}" fill="${brand[mode]}"/>`).join("");
    await writeFile(
      resolve(directory, filename),
      `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">${paths}</svg>`,
    );
    images.push({
      filename,
      idiom: "universal",
      ...(mode === "dark" && {
        appearances: [{ appearance: "luminosity", value: "dark" }],
      }),
    });
  }
  await writeFile(
    resolve(directory, "Contents.json"),
    JSON.stringify({
      images,
      info,
      properties: { "preserves-vector-representation": true },
    }),
  );
}
const target = resolve(destination, "BrandMarks.xcassets");
await rm(target, { recursive: true, force: true });
await rename(catalog, target);
await writeFile(
  resolve(destination, "BrandMarks.xcfilelist"),
  catalogFiles.map((file) => "$(TOT_IOS_PREBUILT_PANELS)/BrandMarks.xcassets/" + file + "\n").join(""),
);
