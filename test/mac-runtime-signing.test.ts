import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { signMacHostBinaries } from "../scripts/mac-runtime-signing.ts";

const hash = (bytes: string) => createHash("sha256").update(bytes).digest("hex");

async function fixture(t: TestContext) {
  const host = await mkdtemp(join(tmpdir(), "tot-runtime-signing-"));
  t.after(() => rm(host, { recursive: true, force: true }));
  const manifest = join(host, "tot-host-release.json");
  const native = join(host, "bin/tot-host");
  const helper = join(host, "resources/bin/tot-tailnet");
  await mkdir(join(host, "bin"));
  await mkdir(join(host, "resources/bin"), { recursive: true });
  await writeFile(native, "original");
  await writeFile(helper, "helper");
  const release = { product: "Tot", sourceDigest: hash("source"), binarySha256: hash("original") };
  await writeFile(manifest, JSON.stringify(release));
  return { host, native, helper, manifest, release };
}

test("signing repins the Blood executable and retains its source identity", async (t) => {
  const f = await fixture(t);
  const signed: string[] = [];
  await signMacHostBinaries(f.host, [f.helper, f.native], (file) => {
    signed.push(file);
    writeFileSync(file, "signed");
  });
  assert.deepEqual(signed, [f.helper, f.native]);
  assert.deepEqual(JSON.parse(await readFile(f.manifest, "utf8")), {
    ...f.release, binarySha256: hash("signed"),
  });
});

test("missing, duplicate, aliased, unexpected and changed binaries fail before signing", async (t) => {
  const f = await fixture(t);
  const sign = () => assert.fail("invalid host must be rejected before signing");
  const alias = join(f.host, "alias");
  await symlink(f.native, alias);
  const unknown = join(f.host, "bin/node");
  await writeFile(unknown, "unknown");
  for (const files of [[f.helper], [f.native, f.native], [alias], [f.native, unknown]]) {
    await assert.rejects(signMacHostBinaries(f.host, files, sign), /Unexpected|mismatched/);
  }
  await writeFile(f.native, "changed");
  await assert.rejects(signMacHostBinaries(f.host, [f.helper, f.native], sign), /mismatched/);
  assert.deepEqual(JSON.parse(await readFile(f.manifest, "utf8")), f.release);
});
