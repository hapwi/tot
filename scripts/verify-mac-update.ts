import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { stageMacUpdate } from "../src/desktop-support/mac-update.ts";

const [version, directory] = process.argv.slice(2);
if (
  process.platform !== "darwin" ||
  process.arch !== "arm64" ||
  !/^\d+\.\d+\.\d+(?:-alpha\.[1-9]\d*)?$/.test(version ?? "") ||
  !directory
)
  throw new Error(
    "Run on Apple Silicon with an exact release version and downloaded asset directory.",
  );

const assets = resolve(directory);
const temporary = await mkdtemp(join(tmpdir(), "tot-mac-update-check-"));
try {
  const appPath = join(temporary, "Applications/Tot.app");
  await mkdir(appPath, { recursive: true });
  await stageMacUpdate({
    version,
    appPath,
    workDirectory: join(temporary, "downloads"),
    fetchAsset: async (name) => {
      if (basename(name) !== name) throw new Error("Unexpected asset path.");
      const file = join(assets, name);
      const info = await stat(file);
      return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
        headers: { "content-length": String(info.size) },
      });
    },
  });
  console.log(`Mac updater staged and verified ${version}; no app was installed or launched.`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
