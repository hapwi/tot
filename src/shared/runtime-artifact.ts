import { isRecord, parseJson } from "./json.ts";
import { parseHeldBuildSource, type HeldBuildSource } from "./held-build-source.ts";

export interface RuntimeManifest {
  files: Record<string, string>;
  links: Record<string, string>;
}
export interface ChatRuntimeArtifact extends RuntimeManifest {
  product: "Tot Chat";
  version: string;
  distribution: string;
  distributionSha256: string;
  entryRelative: string;
  entry: string;
  node: string;
  upstreamCommit: string;
  archiveSha256: string;
  patchSha256: string;
  entrySha256: string;
  lockSha256: string;
  sourceCommit: string;
  sourceDirty: boolean;
  heldSource?: HeldBuildSource | null;
  sourceDirectory: string;
  platform: string;
  arch: string;
}
function stringMap(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}
export function runtimeManifest(value: unknown): RuntimeManifest {
  if (!isRecord(value) || !stringMap(value.files) || !stringMap(value.links))
    throw new Error("The Tot Chat bundle manifest is incomplete.");
  return { files: value.files, links: value.links };
}
export function chatRuntimeArtifact(text: string): ChatRuntimeArtifact {
  const value = parseJson(text);
  const strings = [
    "version",
    "distribution",
    "distributionSha256",
    "entryRelative",
    "entry",
    "node",
    "upstreamCommit",
    "archiveSha256",
    "patchSha256",
    "entrySha256",
    "lockSha256",
    "sourceCommit",
    "sourceDirectory",
    "platform",
    "arch",
  ];
  if (
    !isRecord(value) ||
    value.product !== "Tot Chat" ||
    typeof value.sourceDirty !== "boolean" ||
    strings.some((key) => typeof value[key] !== "string" || !value[key])
  )
    throw new Error("The Tot Chat build artifact is incomplete.");
  runtimeManifest(value);
  if (value.heldSource != null) parseHeldBuildSource(value.heldSource);
  return value as unknown as ChatRuntimeArtifact;
}

export interface NativeWebArtifact {
  sourceCommit: string;
  sourceDirty: boolean;
  sourceChanges: string;
  heldReadmeSha256: string | null;
  heldSource?: HeldBuildSource | null;
  upstreamCommit: string;
  webArchiveSha256: string;
  revision: string;
  distribution: string;
  files: Record<string, string>;
}
export function nativeWebArtifact(text: string): NativeWebArtifact {
  const value = parseJson(text);
  if (
    !isRecord(value) ||
    typeof value.sourceDirty !== "boolean" ||
    (value.heldReadmeSha256 !== null && typeof value.heldReadmeSha256 !== "string") ||
    [
      "sourceCommit",
      "sourceChanges",
      "upstreamCommit",
      "webArchiveSha256",
      "revision",
      "distribution",
    ].some((key) => typeof value[key] !== "string")
  )
    throw new Error("The native client build artifact is incomplete.");
  runtimeManifest({ files: value.files, links: {} });
  if (value.heldSource != null) parseHeldBuildSource(value.heldSource);
  return value as unknown as NativeWebArtifact;
}
