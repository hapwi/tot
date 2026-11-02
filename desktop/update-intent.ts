import { readFile, writeFile, rename, rm } from "node:fs/promises";
import { serviceOrigin } from "./guards.ts";

export type UpdateIntent = { version: string; origin: string; instanceId: string };

function intent(value: UpdateIntent) {
  if (
    !/^\d+\.\d+\.\d+(?:-alpha\.[1-9]\d*)?$/.test(value.version) ||
    !value.instanceId ||
    typeof value.instanceId !== "string" ||
    serviceOrigin(value.origin) !== value.origin ||
    !value.origin.startsWith("http://127.0.0.1:")
  )
    throw new Error("The Tot update must identify an owned local host and exact release.");
  return value;
}

export async function writeUpdateIntent(file: string, value: UpdateIntent) {
  const next = `${file}.next`;
  await writeFile(next, JSON.stringify(intent(value)), { mode: 0o600 });
  await rename(next, file);
}

export async function readUpdateIntent(file: string): Promise<UpdateIntent | null> {
  try {
    return intent(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
}

export function matchesUpdateIntent(
  value: UpdateIntent,
  version: string,
  origin: string,
  instanceId: string,
) {
  return value.version === version && value.origin === origin && value.instanceId === instanceId;
}

export async function clearUpdateIntent(file: string, expected: UpdateIntent) {
  const current = await readUpdateIntent(file);
  if (
    current &&
    matchesUpdateIntent(current, expected.version, expected.origin, expected.instanceId)
  )
    await rm(file, { force: true });
}
