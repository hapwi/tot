import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Pinned from each release's SHA256SUMS.txt. Use baseline x64 even on AVX-capable builders.
const releases = {
  bgrep: {
    version: "0.1.7",
    "linux-x86_64-baseline": "a90b04b757c5e06066c7af1ce5783b796010681f3ec817fd2c4b42e4e2b57d59",
    "macos-arm64": "703ec8375514d3df9766e55b6d1fb4808be2fe4a436f2adfa0be6fab77621880",
  },
  bfd: {
    version: "0.1.2",
    "linux-x86_64-baseline": "4db5411ac587ff0eb314d0e1d683ceca46796c8e52d0ea0df933fe425297690a",
    "macos-arm64": "98f58a5f0cd5b16379774e23f280b5c733b6664d188457c47eda6b57d6185a07",
  },
  bdu: {
    version: "0.1.1",
    "linux-x86_64-baseline": "5879248182be54f8ea2aa17616d3e53dd4891d4c562f17df71a803e68275e59d",
    "macos-arm64": "a38e2f7dbdbd5981c7fcfeecd1b9e95b36fbba3410e3356ab765a8fdd3b3203e",
  },
  bjq: {
    version: "0.1.1",
    "linux-x86_64-baseline": "d1e54ee9a7af3a09183441ece842d0d402009f4b74042980a74ee575477f2852",
    "macos-arm64": "925d9e7f916bc19da97105fc5376711c7f9c6b9102b64bdc4a0285b6b08f550f",
  },
  bawk: {
    version: "0.1.1",
    "linux-x86_64-baseline": "d811d127d51830664fe3a366c9a8943dde49625a77b6d51809f9168343b9a0a4",
    "macos-arm64": "769563443294f135e85c322ff4a4e6b79a1f6188ca4f543e85c234d59cece025",
  },
};

export async function stageBloodTools(root: string, platform = process.platform, arch = process.arch) {
  const target = platform === "linux" && arch === "x64" ? "linux-x86_64-baseline"
    : platform === "darwin" && arch === "arm64" ? "macos-arm64" : null;
  if (!target) throw new Error(`Unsupported Blood target: ${platform}-${arch}`);
  const bin = join(root, "bin/blood");
  await mkdir(bin, { recursive: true });
  await Promise.all(Object.entries(releases).map(async ([name, release]) => {
    const archive = `${name}-${release.version}-${target}.tar.gz`;
    const response = await fetch(`https://blood-lang.org/releases/${name}/v${release.version}/${archive}`, {
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`${archive}: HTTP ${response.status}`);
    const input = Buffer.from(await response.arrayBuffer());
    if (createHash("sha256").update(input).digest("hex") !== release[target])
      throw new Error(`Checksum mismatch for ${archive}`);
    const notices = join(root, "licenses/blood", name);
    await mkdir(notices, { recursive: true });
    for (const member of [name, "LICENSE", "UNICODE-LICENSE.txt"]) {
      const bytes = execFileSync("tar", ["-xzOf", "-", member], { input, maxBuffer: 16 * 1024 * 1024 });
      if (!bytes.length) throw new Error(`Missing ${member} in ${archive}`);
      const executable = member === name;
      await writeFile(join(executable ? bin : notices, member), bytes, {
        mode: executable ? 0o755 : 0o644, flag: "wx",
      });
    }
  }));
}

export function verifyBloodTools(bin: string) {
  for (const [name, { version }] of Object.entries(releases)) {
    const actual = execFileSync(join(bin, name), ["--version"], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    if (actual !== `${name} ${version}`) throw new Error(`Unexpected packaged ${name}: ${actual}`);
  }
}
