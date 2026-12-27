import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { withSmokeScratch } from "./smoke-scratch.ts";

const exec = promisify(execFile);

const target = process.argv[2];
const local = process.argv[3] === "--local";
if (local && process.env.GITHUB_ACTIONS === "true")
  throw new Error("The local smoke mode cannot replace the CI installation gate.");
const root = resolve(import.meta.dirname, "..");
const artifact = JSON.parse(
  await readFile(join(root, `out/desktop-artifact-${target}.json`), "utf8"),
);
const host =
  target === "darwin-arm64"
    ? join(artifact.bundle, "Contents/Resources/app/host")
    : join(artifact.path, "resources/app/host");
const executable =
  target === "darwin-arm64"
    ? join(artifact.bundle, "Contents/MacOS/tot")
    : join(artifact.path, "tot");
await withSmokeScratch(async (temporary, start) => {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(TOT_|T3_|T3CODE_|ELECTRON_RUN_AS_NODE)/.test(key),
    ),
  );
  // Exercise the packaged executable, its supervisor lease and both stores
  // with a disposable HOME and an offline provider. No system service changes.
  const service = start(join(root, "backend/blood/test-packaging.sh"), ["service", host], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: temporary },
    stdio: ["ignore", "inherit", "inherit"],
    timeout: 300000,
  });
  const [serviceCode] = await once(service, "close");
  if (serviceCode !== 0) throw new Error("Packaged Blood host smoke failed.");

  // Smoke-check the packaged native Rune entry directly (no Electron runtime).
  const help = await exec(executable, ["--help"], {
    env: { ...environment, HOME: temporary },
    timeout: 15000,
  });
  if (!help.stdout.includes("Usage: tot-rune"))
    throw new Error("The packaged native Tot executable did not answer --help.");
  const version = await exec(executable, ["--version"], {
    env: { ...environment, HOME: temporary },
    timeout: 15000,
  });
  if (version.stdout.trim() !== `tot-rune ${artifact.version}`)
    throw new Error("The packaged native Tot executable reported a different version.");
  let refusedPairingArg = false;
  try {
    await exec(executable, ["https://host.ts.net/#tot-pair=%7B%7D"], {
      env: { ...environment, HOME: temporary },
      timeout: 15000,
    });
  } catch (error) {
    const stderr =
      error && typeof error === "object" && "stderr" in error ? String(error.stderr) : "";
    refusedPairingArg = stderr.includes("never go on the command line");
  }
  if (!refusedPairingArg)
    throw new Error("The packaged native Tot executable did not refuse pairing links on argv.");
  if (target === "linux-x64" && typeof artifact.appImage === "string") {
    const appImageTmp = join(temporary, "appimage-tmp");
    await mkdir(appImageTmp, { recursive: true });
    const appImage = start(artifact.appImage, ["--help"], {
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        ...environment,
        HOME: temporary,
        TMPDIR: appImageTmp,
        APPIMAGE_EXTRACT_AND_RUN: "1",
      },
      timeout: 30000,
    });
    // Extract-and-run prints each unpacked path. Check the help text as it streams.
    const expected = "Usage: tot-rune";
    let previous = "";
    let sawHelp = false;
    appImage.stdout!.on("data", (chunk: Buffer) => {
      const text = previous + chunk.toString();
      sawHelp ||= text.includes(expected);
      previous = text.slice(1 - expected.length);
    });
    const [code] = await once(appImage, "close");
    if (code !== 0 || !sawHelp)
      throw new Error("The packaged Linux AppImage did not launch the native Tot executable.");
  }

  console.log(`Packaged ${target} Rune client and Blood host passed isolated smoke checks.`);
});
