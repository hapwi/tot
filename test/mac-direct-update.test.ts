import test from "node:test";
import assert from "node:assert/strict";
import {
  macDeveloperIdSigned,
  macUpdateInfo,
  type ReleaseDownloads,
} from "../desktop/release-download.ts";

const version = "0.17.0";
const sha512 = `${"A".repeat(86)}==`;
const manifest = {
  product: "Tot",
  version,
  platform: "darwin",
  arch: "arm64",
  bundleId: "com.hapwi.tot",
  archive: `Tot-${version}-darwin-arm64.zip`,
  archiveSha512: sha512,
  archiveSize: 1234,
  signing: "Developer ID Application: Example (ABCDE12345)",
};
function downloads(overrides: Record<string, unknown> = {}, size = 1234) {
  const resolved: string[] = [];
  const stub = {
    resolved,
    text: async (name: string) => {
      assert.equal(name, `Tot-${version}-darwin-arm64.manifest.json`);
      return JSON.stringify({ ...manifest, ...overrides });
    },
    resolve: async (name: string) => {
      resolved.push(name);
      return {
        name,
        size,
        url: "https://release-assets.githubusercontent.com/github-production-release-asset/1/2?sig=x",
      };
    },
  };
  return stub as unknown as ReleaseDownloads & { resolved: string[] };
}

test("a signed release's manifest becomes the exact-version feed for Squirrel.Mac", async () => {
  const source = downloads();
  const { info, file } = await macUpdateInfo(source, version);
  assert.deepEqual(info.files, [{ url: manifest.archive, sha512, size: 1234 }]);
  assert.equal(info.version, version);
  assert.equal(info.path, manifest.archive);
  assert.equal(file.url.hostname, "release-assets.githubusercontent.com");
  assert.deepEqual(source.resolved, [manifest.archive]);
});

for (const [name, overrides] of [
  ["an unsigned build", { signing: "No application signing performed" }],
  ["another version", { version: "0.16.3" }],
  ["another bundle", { bundleId: "com.example.other" }],
  ["an Intel build", { arch: "x64" }],
  ["a malformed checksum", { archiveSha512: "abc" }],
] as const)
  test(`the Mac feed refuses ${name}`, async () => {
    await assert.rejects(macUpdateInfo(downloads(overrides), version), /manifest does not match/);
  });

test("the Mac feed refuses an asset whose size differs from its manifest", async () => {
  await assert.rejects(macUpdateInfo(downloads({}, 999), version), /size does not match/);
});

test("only a Developer ID signature counts as signed", async () => {
  const run = (stderr: string) => async () => ({ stdout: "", stderr });
  assert.equal(
    await macDeveloperIdSigned(
      "/Applications/Tot.app",
      run(
        "Executable=/x\nAuthority=Developer ID Application: Example (ABCDE12345)\nAuthority=Developer ID Certification Authority\n",
      ),
    ),
    true,
  );
  assert.equal(
    await macDeveloperIdSigned(
      "/Applications/Tot.app",
      run("Signature=adhoc\nTeamIdentifier=not set\n"),
    ),
    false,
  );
  assert.equal(
    await macDeveloperIdSigned("/Applications/Tot.app", async () => {
      throw new Error("code object is not signed at all");
    }),
    false,
  );
});
