import { releaseFeedName } from "./release-version.ts";
import { releaseDownloadUrl, type DownloadTicket } from "./download-security.ts";
import type { ProviderRuntimeOptions } from "electron-updater/out/providers/Provider.js";
import type { AppAdapter } from "electron-updater/out/AppAdapter.js";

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
      return response;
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
  const info = parseUpdateInfo(
    await downloads.text(releaseFeedName(version)),
    releaseFeedName(version),
    new URL("https://github.com/hapwi/tot/"),
  );
  const expected = `Tot-${version}-linux-x64.AppImage`;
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
  const ticket = await downloads.resolve(expected);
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
