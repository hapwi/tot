import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withCodexAppServer, codexInstalledApps } from "../src/codex-app-server.ts";

async function fixture(t: test.TestContext, handler: string) {
  const home = await mkdtemp(join(tmpdir(), "tot-codex-rpc-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const binary = join(home, "codex");
  await writeFile(
    binary,
    `#!${process.execPath}
const readline = require('node:readline');
readline.createInterface({input:process.stdin}).on('line', line => {
  const message = JSON.parse(line);
  const reply = result => process.stdout.write(JSON.stringify({id:message.id,result})+'\\n');
  if (message.method === 'initialize') reply({});
  else { ${handler} }
});
`,
    { mode: 0o700 },
  );
  return { binary, cwd: home, env: { PATH: process.env.PATH } };
}

test("Codex plugin requests return their native result", async (t) => {
  const launch = await fixture(t, "if(message.method==='plugin/read') reply({plugin:{apps:[]}});");
  assert.deepEqual(await withCodexAppServer(launch, (call) => call("plugin/read", {}), 1000), {
    plugin: { apps: [] },
  });
});

test("Codex timeout bounds the whole operation, including calls after the deadline", async (t) => {
  const launch = await fixture(t, "");
  const result = withCodexAppServer(
    launch,
    async (call) => {
      await new Promise((resolve) => setTimeout(resolve, 80));
      return call("plugin/read", {});
    },
    40,
  ).then(
    () => "resolved",
    () => "timed out",
  );
  assert.equal(
    await Promise.race([result, new Promise((resolve) => setTimeout(() => resolve("hung"), 180))]),
    "timed out",
  );
});

test("Codex errors withhold native messages that can contain credentials", async (t) => {
  const launch = await fixture(
    t,
    `if(message.method==='plugin/read') process.stdout.write(JSON.stringify({id:message.id,error:{message:'fixture-secret-token'}})+'\\n');`,
  );
  await assert.rejects(
    withCodexAppServer(launch, (call) => call("plugin/read", {}), 1000),
    (error) => {
      assert.doesNotMatch(String(error), /fixture-secret/);
      assert.match(String(error), /Codex.*request/);
      return true;
    },
  );
});

test("native setup requests cannot be mistaken for successful RPC responses", async (t) => {
  const launch = await fixture(
    t,
    `
    if(message.method==='plugin/read') {
      process.stdout.write(JSON.stringify({id:message.id,method:'mcpServer/elicitation/request',params:{}})+'\\n');
      reply({plugin:{apps:['expected']}});
    }
  `,
  );
  assert.deepEqual(await withCodexAppServer(launch, (call) => call("plugin/read", {}), 1000), {
    plugin: { apps: ["expected"] },
  });
});


test("installed account apps use the committed snapshot without refreshing or signing in", async (t) => {
  const launch = await fixture(t, `if (message.method === 'app/installed' && message.params.forceRefresh === false) reply({apps:[{id:'drive',runtimeName:'Google Drive',enabled:true,callable:true}]});`);
  assert.deepEqual(await codexInstalledApps(launch), [{ id: "drive", runtimeName: "Google Drive", enabled: true, callable: true }]);
});

test("invalid installed-app responses are errors rather than empty connections", async (t) => {
  const launch = await fixture(t, `if (message.method === 'app/installed') reply({apps:[{id:'bad'}]});`);
  await assert.rejects(codexInstalledApps(launch), /unsupported installed-app entry/);
});
