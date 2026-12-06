import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir, rename, rm } from "node:fs/promises";
import { join, dirname } from "node:path";

const files = [
  "chat/browser-runtime.ts",
  "service-lease.ts",
  "shared/browser-transport.ts",
  "shared/browser-duplex.ts",
];
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

/** The launcher must never import runtime code from a development or packaging output folder. */
export async function snapshotChatBridge(source: string, owned: string) {
  const contents = await Promise.all(
    files.map(async (file) => [file, await readFile(join(source, file))] as const),
  );
  const identity = hash(JSON.stringify(contents.map(([file, bytes]) => [file, hash(bytes)])));
  const destination = join(owned, "bridges", identity);
  let present = false;
  try {
    await readFile(join(destination, "package.json"));
    present = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (!present) {
    const staging = `${destination}.staging-${randomUUID()}`;
    try {
      for (const [file, bytes] of contents) {
        await mkdir(dirname(join(staging, file)), { recursive: true, mode: 0o700 });
        await writeFile(join(staging, file), bytes, { flag: "wx", mode: 0o600 });
      }
      await writeFile(join(staging, "package.json"), '{"type":"module"}', {
        flag: "wx",
        mode: 0o600,
      });
      await rename(staging, destination);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  await Promise.all(
    [...contents].map(async ([file, bytes]) => {
      if (hash(await readFile(join(destination, file))) !== hash(bytes))
        throw new Error(
          "The installed Tot browser bridge changed; preserve it and prepare a separate artifact.",
        );
    }),
  );
  return join(destination, "chat/browser-runtime.ts");
}

export async function snapshotChatLauncher(owned: string, content: string) {
  const path = join(owned, `tot-chat-launcher-${hash(content)}`);
  try {
    await writeFile(path, content, { mode: 0o700, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if ((await readFile(path, "utf8")) !== content)
      throw new Error("The installed Tot launcher changed.");
  }
  return path;
}
