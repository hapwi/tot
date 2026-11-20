import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { releaseFeedName } from "./release-version.ts";
import { releaseDownloadUrl, type DownloadTicket } from "./download-security.ts";
import type { ProviderRuntimeOptions } from "electron-updater/out/providers/Provider.js";
import type { AppAdapter } from "electron-updater/out/AppAdapter.js";

const sha256DigestPattern = /^sha256:[a-f0-9]{64}$/;

/** Missing digests stay unchecked, as on the host. GitHub reports a missing digest as null. */
function sha256Digest(digest: unknown) {
  if (digest == null) return undefined;
  if (typeof digest !== "string" || !sha256DigestPattern.test(digest))
    throw new Error("The direct update digest is not a sha256 checksum.");
  return digest.slice("sha256:".length);
}

/** Hash while the caller reads. A mismatch errors the stream before it is treated as complete. */
function verifiedDownload(response: Response, expected: string) {
  const source = response.body;
  if (!source) throw new Error("The direct update download is empty.");
  const reader = source.getReader();
  const hash = createHash("sha256");
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        if (hash.digest("hex") !== expected)
          throw new Error("The direct update download failed its integrity check.");
        controller.close();
        return;
      }
      if (!value) throw new Error("The direct update download failed its integrity check.");
      const bytes = Buffer.from(value);
      hash.update(bytes);
      controller.enqueue(bytes);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/** The paired transport fetches small authorization tickets only, never application files. */
export class ReleaseDownloads {
  private version: string;
  private origin: string;
  private hostFetch: typeof fetch;
  private directFetch: typeof fetch;
  constructor(
    version: string,
    origin: string,
    hostFetch: typeof fetch,
    directFetch: typeof fetch = fetch,
  ) {
    this.version = version;
    this.origin = origin;
    this.hostFetch = hostFetch;
    this.directFetch = directFetch;
  }
  async resolve(name: string): Promise<DownloadTicket> {
    const response = await this.hostFetch(
      `${this.origin}/api/desktop-updates/v${this.version}/direct/${encodeURIComponent(name)}`,
      { redirect: "error", signal: AbortSignal.timeout(25000), cache: "no-store" },
    );
    if (response.status === 404)
      throw new Error(
        "Update this Tot host to authorize direct app downloads. No update file was relayed.",
      );
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json"))
      throw new Error("The Tot host could not authorize this direct release download.");
    const body = await response.text();
    if (body.length > 16000) throw new Error("The release download ticket is too large.");
    const ticket = JSON.parse(body);
    if (
      ticket.name !== name ||
      !Number.isSafeInteger(ticket.size) ||
      ticket.size < 1 ||
      ticket.size > 1024 ** 3
    )
      throw new Error("The release download ticket does not match this asset.");
    releaseDownloadUrl(ticket.url);
    return ticket;
  }
  async asset(name: string): Promise<Response> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const ticket = await this.resolve(name);
      const digest = sha256Digest(ticket.digest);
      let response: Response;
      try {
        // Never use hostFetch here: it carries the host's pairing cookie.
        response = await this.directFetch(ticket.url, {
          redirect: "error",
          credentials: "omit",
          cache: "no-store",
          signal: AbortSignal.timeout(15 * 60 * 1000),
        });
      } catch {
        throw new Error(
          "The direct GitHub update download failed. Check this computer's connection and retry.",
        );
      }
      if ([401, 403].includes(response.status) && attempt === 0) {
        await response.body?.cancel();
        continue; // Renew an expired signed URL once, without relaying the file.
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(
          "GitHub could not deliver this update. Retry to obtain a fresh download URL.",
        );
      }
      return digest ? verifiedDownload(response, digest) : response;
    }
    throw new Error("The direct update download could not be authorized.");
  }
  async text(name: string) {
    const response = await this.asset(name);
    if (Number(response.headers.get("content-length")) > 64000)
      throw new Error("The update metadata exceeds its supported size.");
    const reader = response.body?.getReader();
    if (!reader) throw new Error("The update metadata is empty.");
    const parts: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > 64000) throw new Error("The update metadata exceeds its supported size.");
        parts.push(value);
      }
    } finally {
      await reader.cancel();
    }
    return Buffer.concat(parts).toString("utf8");
  }
}

/** Exact-version Linux feed, resolved to a fresh direct CDN URL without request credentials. */
export async function linuxUpdateInfo(downloads: ReleaseDownloads, version: string) {
  const { parseUpdateInfo } = await import("electron-updater/out/providers/Provider.js");
  const expected = `Tot-${version}-linux-x64.AppImage`;
  const [feed, ticket] = await Promise.all([
    downloads.text(releaseFeedName(version)),
    downloads.resolve(expected),
  ]);
  const info = parseUpdateInfo(
    feed,
    releaseFeedName(version),
    new URL("https://github.com/hapwi/tot/"),
  );
  const file = info.files?.[0];
  if (
    info.version !== version ||
    info.files?.length !== 1 ||
    file?.url !== expected ||
    !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512) ||
    !Number.isSafeInteger(file.size) ||
    file.size! < 1
  )
    throw new Error("The direct Linux feed does not match the selected release.");
  if (file.size !== ticket.size)
    throw new Error("The Linux update asset size does not match its feed.");
  return { info, file: { url: releaseDownloadUrl(ticket.url), info: file } };
}

export async function createDirectLinuxUpdater(
  downloads: ReleaseDownloads,
  version: string,
  app?: AppAdapter,
) {
  const [{ default: updater }, { Provider }] = await Promise.all([
    import("electron-updater"),
    import("electron-updater/out/providers/Provider.js"),
  ]);
  class DirectProvider extends Provider<Awaited<ReturnType<typeof linuxUpdateInfo>>["info"]> {
    private file: Awaited<ReturnType<typeof linuxUpdateInfo>>["file"] | undefined;
    constructor(_configuration: unknown, _updater: unknown, runtime: ProviderRuntimeOptions) {
      super({ ...runtime, isUseMultipleRangeRequest: false });
    }
    async getLatestVersion() {
      const result = await linuxUpdateInfo(downloads, version);
      this.file = result.file;
      return result.info;
    }
    resolveFiles() {
      if (!this.file) throw new Error("Check the direct update feed first.");
      return [this.file];
    }
  }
  const result = new updater.AppImageUpdater(
    { provider: "custom", updateProvider: DirectProvider },
    app,
  );
  result.logger = { info() {}, warn() {}, error() {}, debug() {} };
  return result;
}

/**
 * Exact-version Mac feed built from the release manifest, which carries the archive's SHA-512 and
 * size, resolved to a fresh direct download URL. Squirrel.Mac then checks the new app's signature.
 */
export async function macUpdateInfo(downloads: ReleaseDownloads, version: string) {
  const archive = `Tot-${version}-darwin-arm64.zip`;
  const [metadata, ticket] = await Promise.all([
    downloads.text(`Tot-${version}-darwin-arm64.manifest.json`),
    downloads.resolve(archive),
  ]);
  const manifest = JSON.parse(metadata);
  if (
    manifest?.product !== "Tot" ||
    manifest.version !== version ||
    manifest.platform !== "darwin" ||
    manifest.arch !== "arm64" ||
    manifest.bundleId !== "com.hapwi.tot" ||
    manifest.archive !== archive ||
    !/^[A-Za-z0-9+/]{86}==$/.test(manifest.archiveSha512) ||
    !Number.isSafeInteger(manifest.archiveSize) ||
    manifest.archiveSize < 1 ||
    !/^Developer ID Application\b/.test(manifest.signing ?? "")
  )
    throw new Error("The Mac release manifest does not match the selected signed release.");
  if (ticket.size !== manifest.archiveSize)
    throw new Error("The Mac update asset size does not match its manifest.");
  const file = { url: archive, sha512: manifest.archiveSha512 as string, size: ticket.size };
  return {
    info: {
      version,
      files: [file],
      path: archive,
      sha512: file.sha512,
      releaseDate: new Date().toISOString(),
    },
    file: { url: releaseDownloadUrl(ticket.url), info: file },
  };
}

/** The updater configuration Electron's updater expects in Resources; the same file Linux ships. */
export const UPDATE_CONFIG =
  "provider: generic\nurl: https://tot.invalid/\nchannel: latest\nupdaterCacheDirName: tot-desktop-updater\n";

export async function createDirectMacUpdater(
  downloads: ReleaseDownloads,
  version: string,
  app?: AppAdapter,
  /** Where to write the updater configuration when the app bundle lacks one (0.17.0 and 0.17.1). */
  fallbackDirectory?: string,
) {
  const [{ default: updater }, { Provider }] = await Promise.all([
    import("electron-updater"),
    import("electron-updater/out/providers/Provider.js"),
  ]);
  class DirectProvider extends Provider<Awaited<ReturnType<typeof macUpdateInfo>>["info"]> {
    private file: Awaited<ReturnType<typeof macUpdateInfo>>["file"] | undefined;
    constructor(_configuration: unknown, _updater: unknown, runtime: ProviderRuntimeOptions) {
      super({ ...runtime, isUseMultipleRangeRequest: false });
    }
    async getLatestVersion() {
      const result = await macUpdateInfo(downloads, version);
      this.file = result.file;
      return result.info;
    }
    resolveFiles() {
      if (!this.file) throw new Error("Check the direct update feed first.");
      return [this.file];
    }
  }
  const result = new updater.MacUpdater(
    { provider: "custom", updateProvider: DirectProvider },
    app,
  );
  const bundled = join(process.resourcesPath ?? "", "app-update.yml");
  if (fallbackDirectory && !existsSync(bundled)) {
    const config = join(fallbackDirectory, "app-update.yml");
    await writeFile(config, UPDATE_CONFIG, { mode: 0o600 });
    result.updateConfigPath = config;
  }
  result.logger = { info() {}, warn() {}, error() {}, debug() {} };
  return result;
}

/** Whether this app carries a Developer ID signature, which Squirrel.Mac needs to update it. */
export async function macDeveloperIdSigned(
  appPath: string,
  run: (file: string, args: string[]) => Promise<{ stdout: string; stderr: string }>,
) {
  try {
    const { stderr } = await run("/usr/bin/codesign", ["-dv", "--verbose=2", appPath]);
    return /^Authority=Developer ID Application: /m.test(stderr);
  } catch {
    return false;
  }
}
