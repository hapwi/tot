// All transcripts, credentials and host databases live in a disposable home.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, copyFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { sidebarUsage } from "../../src/chat/sidebar-usage.ts";

const cwd = mkdtempSync(join(tmpdir(), "tot-sidebar-"));
const home = join(cwd, "offline");
const sessions = join(home, "sessions", "2026", "12", "01");
mkdirSync(sessions, { recursive: true });
const today = new Date().toISOString().slice(0,10);
const stamp = (age, seconds = 0) => new Date(Date.parse(today+"T12:00:00Z") - age*86400000 + seconds*1000).toISOString();
const meta = { type: "session_meta", payload: { id: "original" } };
const model = model => ({ type: "turn_context", payload: { model } });
const count = (age, input, output, seconds = 0) => ({ timestamp: stamp(age, seconds), type: "event_msg",
  payload: { type: "token_count", info: { last_token_usage: { input_tokens: input, cached_input_tokens: 1,
    output_tokens: output, reasoning_output_tokens: 1 }, total_token_usage: { input_tokens: 999999 } } } });
const save = (name, lines) => writeFileSync(join(sessions,name),lines.map(value=>JSON.stringify(value)).join("\n"));
const bucket = (age,model,tokens) => ({ day: stamp(age).slice(0,10), provider: "codex", model, records: 1,
  totals: { uncachedInputTokens: tokens, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0 } });
const expected = (buckets, distinctSessions) => JSON.parse(JSON.stringify(sidebarUsage({
  contractVersion: 6, untilDay: today, sinceDay: "1970-01-01", buckets, sources: [{status:"ok", distinctSessions}],
})));

async function read(checkAccess=false, unavailable=false) {
  const child = spawn(resolve(process.argv[2]), [], { cwd, env: { PATH: "/usr/bin:/bin", HOME: cwd, TZ:"UTC",
    CODEX_HOME: home, TOT_BLOOD_CODEX: "/bin/false", TOT_BLOOD_PORT: "0" }, stdio:["ignore","pipe","inherit"] });
  const exit = once(child,"exit");
  try {
    const [origin] = await once(createInterface({input:child.stdout}),"line", {signal:AbortSignal.timeout(5000)});
    const url = origin + "/api/usage/sidebar";
    assert.equal((await fetch(url,{headers:{origin:"https://other.invalid"}})).status,403);
    if (unavailable) {
      assert.equal((await fetch(url,{headers:{origin}})).status,503);
      assert.equal((await fetch(origin+"/api/device-access",{headers:{origin}})).status,200);
      return;
    }
    if (checkAccess) {
      const db = new DatabaseSync(join(cwd,"tot-dev.sqlite"),{readOnly:true});
      const instance = JSON.parse(db.prepare("SELECT value FROM settings WHERE key='pairing:instanceId'").get().value);
      db.close();
      const post = (path, body, headers={}) => fetch(origin+path,{method:"POST",headers:{
        origin,"X-Tot-Request":"1","content-type":"application/json",...headers},body:JSON.stringify(body)});
      for (const access of ["read","control"]) {
        const {code} = await (await post("/api/machines/invite",{origin,access,label:"Client"})).json();
        const {"accessToken":token} = await (await post("/pairing/exchange",{code,deviceLabel:"Laptop"},{"X-Tot-Instance":instance})).json();
        assert(token);
        const r = await fetch(url,{headers:{origin,"X-Tot-Instance":instance,Authorization:"Bearer "+token}});
        assert.equal(r.status,access==="control"?200:403);
      }
    }
    for (let i=0; i<80; i++) {
      const r = await fetch(url,{headers:{origin},signal:AbortSignal.timeout(3000)});
      assert.equal(r.status,200);
      assert.equal(r.headers.get("cache-control"),"private, no-store");
      const data = await r.json();
      if (!data.refreshing) return data;
      await delay(75);
    }
    assert.fail("Sidebar scan did not finish");
  } finally {
    child.kill();
    await exit;
  }
}

try {
  assert.deepEqual(await read(true),expected([],0));
  save("one.jsonl",[meta,count(160,10,3),model("a"),count(160,10,3),count(160,10,3),
    {type:"message",payload:{text:"private text".repeat(24000)}},count(10,40,4),model("b"),
    count(1,4,3),count(0,5,5),count(0,4,3),count(0,5,5)]);
  copyFileSync(join(sessions,"one.jsonl"),join(sessions,"copy.jsonl"));
  save("fork.jsonl",[{type:"session_meta",timestamp:stamp(0),payload:{id:"child",forked_from_id:"original"}},
    meta,model("b"),count(0,500,1),model("c"),count(0,8,4,6)]);
  save("unrelated.txt",[meta,model("fake"),count(0,10000,1)]);
  symlinkSync(join(sessions,"unrelated.txt"),join(sessions,"link.jsonl"));
  const full = await read();
  assert.deepEqual(full,expected([bucket(160,"a",13),bucket(10,"a",44),bucket(1,"b",7),bucket(0,"b",27),bucket(0,"c",12)],2));
  assert.deepEqual(await read(),full);
  rmSync(join(sessions,"copy.jsonl"));
  save("one.jsonl",[meta,model("d"),count(2,2,4)]);
  assert.deepEqual(await read(),expected([bucket(2,"d",6),bucket(0,"c",12)],2));
  const db = new DatabaseSync(join(cwd,"tot-dev.usage.sqlite"),{readOnly:true});
  assert.equal(db.prepare("SELECT count(*) n FROM samples").get().n,2);
  db.close();
  save("huge.jsonl",[{type:"message",payload:{text:"x".repeat(4200000)}}]);
  for (let i=0;i<2;i++) assert.equal((await read()).partial,true);
  rmSync(join(cwd,"tot-dev.usage.sqlite"));
  mkdirSync(join(cwd,"tot-dev.usage.sqlite"));
  await read(false,true);
  console.log("4 offline snapshots matched TypeScript, 147 days, 3 ranges, 103 historical tokens. Access, partial and cache failure checks passed.");
} finally {
  rmSync(cwd,{recursive:true,force:true});
}
