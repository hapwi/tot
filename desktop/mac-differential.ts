import type { MacDelta } from "./mac-update.ts";
import type { ReleaseDownloads } from "./release-download.ts";
import type { HttpExecutor } from "builder-util-runtime";
import type { ClientRequest } from "node:http";

/** Reuse electron-updater's block reconstruction and digest checks with Tot's verified installer. */
export async function downloadMacDelta(
  input: MacDelta,
  downloads: Pick<ReleaseDownloads, "resolve">,
  executor?: HttpExecutor<ClientRequest>,
) {
  const [{ GenericDifferentialDownloader }, { CancellationToken }, { ElectronHttpExecutor }] =
    await Promise.all([
      import("electron-updater/out/differentialDownloader/GenericDifferentialDownloader.js"),
      import("builder-util-runtime"),
      import("electron-updater/out/electronHttpExecutor.js"),
    ]);
  const ticket = await downloads.resolve(input.name);
  if (ticket.size !== input.size) throw new Error("The differential asset size changed.");
  // Keep signed URLs out of logs. The updater library may otherwise log complete range URLs.
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  await new GenericDifferentialDownloader(
    { size: input.size, sha512: input.sha512 },
    executor ?? new ElectronHttpExecutor(),
    {
      oldFile: input.oldFile,
      newFile: input.destination,
      newUrl: new URL(ticket.url),
      requestHeaders: null,
      isUseMultipleRangeRequest: false,
      cancellationToken: new CancellationToken(),
      logger,
      onProgress: (progress) => input.onProgress(progress.percent),
    },
  ).download(input.oldBlockMap, input.newBlockMap);
}
