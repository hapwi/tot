import { readFileSync } from "node:fs";
import { objectJson } from "./shared/json.ts";

const manifest = objectJson(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
if (typeof manifest.version !== "string") throw new Error("Tot package version is missing.");
export const version = manifest.version;
