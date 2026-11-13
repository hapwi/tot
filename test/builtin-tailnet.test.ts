import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { BuiltinTailnet, parseTailnetStatus, tailnetHostname } from "../src/builtin-tailnet.ts";

test("built-in network accepts only private HTTPS and Tailscale sign-in addresses", () => {
  assert.equal(tailnetHostname("AbC-123456789012345"), "tot-abc123456789");
  assert.equal(
    parseTailnetStatus(
      JSON.stringify({ state: "ready", address: "https://tot-studio.example.ts.net" }),
    ).address,
    "https://tot-studio.example.ts.net",
  );
  for (const address of [
    "http://tot.example.ts.net",
    "https://tot.example.com",
    "https://user@tot.example.ts.net",
    "https://tot.example.ts.net/path",
    "https://tot.example.ts.net:8443",
  ])
    assert.throws(() => parseTailnetStatus(JSON.stringify({ state: "ready", address })));
  assert.throws(() => parseTailnetStatus('{"state":"ready"}'));
  assert.throws(() =>
    parseTailnetStatus('{"state":"needs_login","authUrl":"https://evil.example/signin"}'),
  );
  assert.equal(
    parseTailnetStatus('{"state":"needs_login","authUrl":"https://login.tailscale.com/a/fixture"}')
      .state,
    "needs_login",
  );
});

test("built-in host keeps node state through stop and restart without inheriting an auth key", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-tailnet-"));
  const binary = join(dir, "helper");
  writeFileSync(
    binary,
    `#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2);const dir=args[args.indexOf('--state-dir')+1];if(process.env.TS_AUTHKEY)process.exit(2);fs.writeFileSync(dir+'/retained','identity');console.log(JSON.stringify({state:'needs_login',authUrl:'https://login.tailscale.com/a/fixture'}));setTimeout(()=>console.log(JSON.stringify({state:'ready',address:'https://tot.fixture.ts.net'})),20);process.stdin.resume();process.stdin.on('end',()=>process.exit(0));`,
    { mode: 0o700 },
  );
  let ready!: () => void;
  let seen = new Promise<void>((resolve) => (ready = resolve));
  const host = new BuiltinTailnet({
    binary,
    dataDir: dir,
    origin: "http://127.0.0.1:4317",
    onStatus(value) {
      if (value.state === "ready") ready();
    },
  });
  t.after(async () => {
    await host.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const prior = process.env.TS_AUTHKEY;
  process.env.TS_AUTHKEY = "must-not-reach-helper";
  try {
    host.start("tot-fixture");
  } finally {
    if (prior === undefined) delete process.env.TS_AUTHKEY;
    else process.env.TS_AUTHKEY = prior;
  }
  await seen;
  await host.stop();
  assert.equal(host.status.state, "disabled");
  assert.equal(readFileSync(join(dir, "tailnet/retained"), "utf8"), "identity");
  seen = new Promise((resolve) => (ready = resolve));
  host.start("tot-fixture");
  await seen;
  assert.equal(host.status.address, "https://tot.fixture.ts.net");
  assert.throws(() => host.start("bad/name"));
});
