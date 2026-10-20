import { readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import type { ConnectionRecord } from "../shared/settings.ts";
import { isRecord } from "../shared/json.ts";

export function localWorkerConnection(
  connection: unknown,
): connection is Pick<ConnectionRecord, "endpoint"> {
  if (!isRecord(connection) || typeof connection.endpoint !== "string") return false;
  try {
    const endpoint = new URL(connection.endpoint);
    return (
      endpoint.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)
    );
  } catch {
    return false;
  }
}

export async function localProviderDirectory(
  source: unknown,
  connection: Pick<ConnectionRecord, "environmentId" | "endpoint"> | null,
) {
  if (
    !connection ||
    !isRecord(source) ||
    !isRecord(source.environment) ||
    source.environment.environmentId !== connection.environmentId
  )
    return null;
  if (!localWorkerConnection(connection)) return null;
  if (typeof source.keybindingsConfigPath !== "string" || !isAbsolute(source.keybindingsConfigPath))
    return null;
  try {
    const directory = await realpath(dirname(source.keybindingsConfigPath));
    return (await readFile(join(directory, "environment-id"), "utf8")).trim() ===
      connection.environmentId
      ? directory
      : null;
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string" &&
      ["ENOENT", "ENOTDIR", "EACCES"].includes(error.code)
    )
      return null;
    throw error;
  }
}
