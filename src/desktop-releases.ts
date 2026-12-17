import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { releaseDownloadUrl, type DownloadTicket } from "./desktop-support/download-security.ts";
import { downloadStallMs, writeHashedBody } from "./update-download.ts";

const exec = promisify(execFile);
import { distributionRepository as repository } from "./desktop-support/release-version.ts";
import {
  alphaVersion,
  stableVersion,
  releaseVersion,
  newerVersion,
  releaseFeedName,
} from "./desktop-support/release-version.ts";
export { alphaVersion, newerVersion } from "./desktop-support/release-version.ts";
type Asset = { id: number; name: string; size: number; digest?: string };
export type DesktopRelease = {
  id: number;
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  published_at: string | null;
  body?: string | null;
  assets: Asset[];
};
export function publishedAlpha(releases: DesktopRelease[]) {
  return publishedRelease(releases.filter((release) => alphaVersion(release.tag_name.slice(1))));
}
export function publishedRelease(releases: DesktopRelease[]) {
  return (
    releases
      .filter(
        (r) =>
          !r.draft &&
          !(stableVersion(r.tag_name.slice(1)) && r.prerelease) &&
          r.published_at &&
          releaseVersion(r.tag_name.slice(1)) &&
          r.tag_name.startsWith("v"),
      )
      .sort((a, b) =>
        newerVersion(a.tag_name.slice(1), b.tag_name.slice(1))
          ? -1
          : newerVersion(b.tag_name.slice(1), a.tag_name.slice(1))
            ? 1
            : 0,
      )[0] ?? null
  );
}
export function interveningReleases(releases: DesktopRelease[], current: string, target: string) {
  return releases
    .filter(
      (release) =>
        publishedRelease([release]) &&
        newerVersion(release.tag_name.slice(1), current) &&
        !newerVersion(release.tag_name.slice(1), target),
    )
    .sort((a, b) => (newerVersion(a.tag_name.slice(1), b.tag_name.slice(1)) ? -1 : 1))
    .map((release) => ({
      version: release.tag_name.slice(1),
      ...releaseNotes(release),
    }));
}
function releaseNotes(release: DesktopRelease) {
  const body = typeof release.body === "string" ? release.body : null;
  return {
    notes: body === null ? null : body.slice(0, 20000),
    ...(body !== null && body.length > 20000 ? { notesTruncated: true } : {}),
  };
}
export function releaseAsset(release: DesktopRelease, name: string) {
  const version = release.tag_name.slice(1);
  const allowed = [
    releaseFeedName(version),
    `Tot-${version}-linux-x64.AppImage`,
    `Tot-${version}-linux-x64.zip`,
    `Tot-${version}-linux-x64.manifest.json`,
    `Tot-${version}-linux-x64.sha256`,
    `Tot-${version}-darwin-arm64.zip`,
    `Tot-${version}-darwin-arm64.dmg`,
    `Tot-${version}-darwin-arm64.manifest.json`,
    `Tot-${version}-darwin-arm64.sha256`,
    `Tot-${version}-darwin-arm64.zip.blockmap`,
  ];
  if (!allowed.includes(name)) throw new Error("Unknown Tot release asset.");
  const asset = release.assets.find((a) => a.name === name);
  if (
    !asset ||
    !Number.isSafeInteger(asset.id) ||
    asset.id < 1 ||
    !Number.isSafeInteger(asset.size) ||
    asset.size < 1 ||
    asset.size > 1024 ** 3
  )
    throw new Error("This Tot release does not include the requested app.");
  return asset;
}

/** Broker authorization only. No binary body is downloaded or forwarded by the host. */
export async function directAssetTicket(
  release: DesktopRelease,
  name: string,
  options: { fetch?: typeof fetch; authorize?: () => Promise<string>; privateRepository?: boolean } = {},
): Promise<DownloadTicket> {
  const asset = releaseAsset(release, name);
  const request = async (token?: string) =>
    (options.fetch ?? fetch)(
      `https://api.github.com/repos/${repository}/releases/assets/${asset.id}`,
      {
        headers: {
          accept: "application/octet-stream",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        redirect: "manual",
        signal: AbortSignal.timeout(20000),
        cache: "no-store",
      },
    );
  const authorize = options.authorize ?? githubReleaseToken;
  let response = options.privateRepository ? undefined : await request();
  if (!response || [401, 403, 404].includes(response.status)) {
    await response?.body?.cancel();
    response = await request(await authorize());
  }
  const location = response.headers.get("location");
  await response.body?.cancel();
  if (![301, 302, 303, 307, 308].includes(response.status) || !location)
    throw new Error(
      "GitHub could not authorize a direct update download. Check the host's GitHub access.",
    );
  return { name, url: releaseDownloadUrl(location).href, size: asset.size, digest: asset.digest };
}

async function githubReleaseToken() {
  try {
    const { stdout } = await exec("gh", ["auth", "token", "--hostname", "github.com"], {
      timeout: 10000, maxBuffer: 16000,
    });
    const token = stdout.trim();
    if (token) return token;
  } catch {
    // Do not expose command output from the credential broker.
  }
  throw new Error("GitHub could not authorize this download. Check GitHub access on the Tot host and retry.");
}

/** Called only for the GitHub locator of an authorized registered project. */
export async function latestGitHubProjectRelease(locator: string) {
  const repo = /^github\.com\/([a-z0-9_-]+\/[a-z0-9_.-]+)$/iu.exec(locator)?.[1];
  if (!repo || repo.split("/").some((part) => part === "." || part === "..")) return null;
  const path = `repos/${repo}/releases/latest`;
  let release: Partial<DesktopRelease> & { html_url?: unknown };
  try {
    const response = await fetch(`https://api.github.com/${path}`, {
      redirect: "error", signal: AbortSignal.timeout(2000),
      headers: { accept: "application/vnd.github+json" },
    });
    if (!response.ok) throw new Error("Repository release isn’t publicly readable.");
    release = await response.json();
  } catch {
    try {
      const { stdout } = await exec("gh", ["api", "--hostname", "github.com", path], {
        timeout: 4000, maxBuffer: 512 * 1024,
      });
      release = JSON.parse(stdout);
    } catch {
      return null;
    }
  }
  if (release?.draft !== false || release.prerelease !== false || !release.published_at ||
      typeof release.tag_name !== "string" || !release.tag_name.trim() ||
      typeof release.html_url !== "string" ||
      !release.html_url.toLowerCase().startsWith(`https://github.com/${repo.toLowerCase()}/releases/tag/`)) return null;
  return { tag: release.tag_name, body: typeof release.body === "string" ? release.body : "" };
}

/** Private GitHub access stays on the host. Only published Tot release assets are exposed. */
export class DesktopReleases {
  private checked = 0;
  private latest: DesktopRelease | null = null;
  private releases: DesktopRelease[] = [];
  private checking: Promise<DesktopRelease | null> | null = null;
  private exactChecks = new Map<string, Promise<DesktopRelease>>();
  private privateAccessUntil = 0;
  private authorizing: Promise<string> | null = null;
  private downloads = new Map<number, Promise<string>>();
  private directory: string;
  constructor(directory: string) {
    this.directory = directory;
  }
  private async api(path: string, slurp = false, timing = { fetchMs: 10_000, ghMs: 20_000 }) {
    // Open-source releases need no GitHub account. Private installs use the host's gh login.
    try {
      let url: string | null = `https://api.github.com/repos/${repository}/${path}`;
      const pages: unknown[] = [];
      while (url) {
        const response: Response = await fetch(url, {
          headers: { accept: "application/vnd.github+json" },
          redirect: "error",
          signal: AbortSignal.timeout(timing.fetchMs),
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Private or unavailable release.");
        const data: unknown = await response.json();
        if (!slurp) return data;
        pages.push(data);
        url = response.headers.get("link")?.match(/<([^>]+)>; rel="next"/)?.[1] ?? null;
        if (url && !url.startsWith(`https://api.github.com/repos/${repository}/releases?`))
          throw new Error("Unexpected release page.");
      }
      return pages;
    } catch {
      /* Try the host's existing private-repository authorization. */
    }
    try {
      const { stdout } = await exec(
        "gh",
        ["api", ...(slurp ? ["--paginate", "--slurp"] : []), `repos/${repository}/${path}`],
        { timeout: timing.ghMs, maxBuffer: 8 * 1024 * 1024 },
      );
      const data = JSON.parse(stdout);
      this.privateAccessUntil = Date.now() + 60000;
      return data;
    } catch {
      throw new Error(
        "Tot could not check for updates. Check the connection to GitHub and try again.",
      );
    }
  }
  async current(options: { refresh?: boolean } = {}) {
    if (!options.refresh && Date.now() - this.checked < 60000) return this.latest;
    this.checking ??= this.api("releases?per_page=100", true)
      .then((pages) => {
        this.releases = pages.flat();
        this.latest = publishedRelease(this.releases);
        this.checked = Date.now();
        return this.latest;
      })
      .finally(() => {
        this.checking = null;
      });
    return this.checking;
  }
  async view(current: string, options: { refresh?: boolean } = {}) {
    const release = await this.current(options);
    if (!release) return { available: false, version: null, releaseUrl: null, notes: null };
    return {
      available: newerVersion(release.tag_name.slice(1), current),
      version: release.tag_name.slice(1),
      // Installed clients through 2.18.2 validate the private tag URL literally.
      // Bytes and tickets always come from the verified public mirror.
      releaseUrl: `https://github.com/${newerVersion(current, "2.18.2") ? repository : "hapwi/tot"}/releases/tag/${release.tag_name}`,
      releases: interveningReleases(this.releases, current, release.tag_name.slice(1)),
      // Retained for older desktop clients.
      ...releaseNotes(release),
    };
  }
  async publishedNotes(version: string) {
    const latest = version === "latest";
    if (!latest && !stableVersion(version)) return null;
    const tag = latest ? null : `v${version}`;
    const cached = tag && Date.now() - this.checked < 60_000
      ? this.releases.find((release) => release.tag_name === tag)
      : undefined;
    const release = publishedRelease([cached ?? await this.api(tag ? `releases/tags/${tag}` : "releases/latest", false, {
      fetchMs: 2_000, ghMs: 5_000,
    })]);
    if (!release || (tag && release.tag_name !== tag) || !stableVersion(release.tag_name.slice(1))) return null;
    // Source hashes and build attempts are provenance, not changes shipped to the user.
    return { version: release.tag_name.slice(1), notes: release.body?.split(/^\s*(?:Source|Attempt):/m, 1)[0]?.trim() ?? "" };
  }
  async asset(tag: string, name: string) {
    if (!tag.startsWith("v") || !releaseVersion(tag.slice(1)))
      throw new Error("Choose an exact Tot release.");
    const release = publishedRelease([await this.api(`releases/tags/${tag}`)]);
    if (!release || release.tag_name !== tag) throw new Error("This Tot release is not published.");
    const asset = releaseAsset(release, name);
    let download = this.downloads.get(asset.id);
    if (!download) {
      download = this.download(release, asset).catch((error) => {
        this.downloads.delete(asset.id);
        throw error;
      });
      this.downloads.set(asset.id, download);
    }
    return {
      path: await download,
      size: asset.size,
      type: name.endsWith(".yml") ? "application/yaml" : "application/octet-stream",
    };
  }
  async direct(tag: string, name: string) {
    if (!tag.startsWith("v") || !releaseVersion(tag.slice(1)))
      throw new Error("Choose an exact Tot release.");
    const cached = Date.now() - this.checked < 60000
      ? publishedRelease(this.releases.filter((r) => r.tag_name === tag))
      : null;
    let lookup = this.exactChecks.get(tag);
    if (!cached && !lookup) {
      lookup = this.api(`releases/tags/${tag}`).then((data) => {
        const release = publishedRelease([data]);
        if (release?.tag_name !== tag) throw new Error("This Tot release is not published.");
        return release;
      }).finally(() => this.exactChecks.delete(tag));
      this.exactChecks.set(tag, lookup);
    }
    const release = cached ?? await lookup!;
    return directAssetTicket(release, name, {
      privateRepository: Date.now() < this.privateAccessUntil,
      authorize: () => this.authorizing ??= githubReleaseToken().finally(() => {
        this.authorizing = null;
      }),
    });
  }
  private async download(release: DesktopRelease, asset: Asset) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const destination = join(this.directory, String(asset.id));
    const valid = async (path: string) => {
      try {
        if ((await stat(path)).size !== asset.size) return false;
        if (asset.digest?.startsWith("sha256:")) {
          const hash = createHash("sha256");
          for await (const chunk of createReadStream(path)) hash.update(chunk);
          return `sha256:${hash.digest("hex")}` === asset.digest;
        }
        return true;
      } catch {
        return false;
      }
    };
    if (await valid(destination)) return destination;
    const temporary = await mkdtemp(join(this.directory, ".download-"));
    try {
      const path = join(temporary, asset.name);
      let directHash: string | null = null;
      try {
        // gh works for the existing private repo. Public downloads also work without gh/login.
        await exec(
          "gh",
          [
            "release",
            "download",
            release.tag_name,
            "--repo",
            repository,
            "--pattern",
            asset.name,
            "--dir",
            temporary,
          ],
          { timeout: 600000, maxBuffer: 64000 },
        );
      } catch {
        const controller = new AbortController();
        let stall = setTimeout(() => controller.abort(), downloadStallMs);
        const touch = () => {
          clearTimeout(stall);
          stall = setTimeout(() => controller.abort(), downloadStallMs);
        };
        try {
          const response = await fetch(
            `https://github.com/${repository}/releases/download/${release.tag_name}/${asset.name}`,
            { signal: controller.signal },
          );
          if (!response.ok || !response.body)
            throw new Error(
              "The Tot release download failed. Check the host's repository access and try again.",
            );
          directHash = await writeHashedBody(response.body, path, {
            limit: asset.size,
            expectedSize: asset.size,
            onChunk: touch,
          });
        } finally {
          clearTimeout(stall);
        }
      }
      if (directHash !== null) {
        if (asset.digest?.startsWith("sha256:") && `sha256:${directHash}` !== asset.digest)
          throw new Error("The Tot release download failed its integrity check.");
      } else if (!(await valid(path)))
        throw new Error("The Tot release download failed its integrity check.");
      // Updater metadata may only point back to the exact release through this host.
      if (asset.name === releaseFeedName(release.tag_name.slice(1))) {
        const text = await readFile(path, "utf8");
        const expected = `Tot-${release.tag_name.slice(1)}-linux-x64.AppImage`;
        if (
          text
            .match(/^\s*(?:- )?url: (.+)$/gm)
            ?.some((line) => line.trim() !== `- url: ${expected}`) ||
          text.match(/^path: (.+)$/gm)?.some((line) => line !== `path: ${expected}`) ||
          !text.includes(`path: ${expected}\n`) ||
          !text.includes(`  - url: ${expected}\n`) ||
          /https?:|\.\.\/|\\/.test(text)
        )
          throw new Error("Unexpected Tot update metadata.");
      }
      await rename(path, destination);
      return destination;
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
}
