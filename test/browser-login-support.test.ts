import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, symlink, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createCipheriv, createHash, pbkdf2Sync } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import {
  discoverSources,
  parseFirefoxProfiles,
  publicSources,
  sourceRunning,
  type DiscoveredSource,
} from "../desktop/browser-import-sources.ts";
import { BrowserCookieImport, prepareImportedCookie } from "../desktop/browser-import.ts";
import {
  CookieReadError,
  cookieScope,
  decryptChromiumCookie,
  readSqliteCookies,
  withCookieSnapshot,
  type ImportedCookie,
} from "../desktop/browser-cookie-readers.ts";
import { parseBinaryCookies } from "../desktop/browser-safari-cookies.ts";
import {
  initializeBrowserStorage,
  linuxPasswordStore,
  storageCapability,
} from "../desktop/linux-secret-storage.ts";

const cookie: ImportedCookie = {
  url: "https://example.test/",
  name: "__Host-session",
  value: "synthetic-only",
  path: "/",
  secure: true,
  httpOnly: true,
  sameSite: "lax",
};
const source: DiscoveredSource = {
  id: "firefox",
  name: "Firefox",
  root: "/fixture",
  engine: "firefox",
  profiles: [
    {
      id: "profile",
      name: "Synthetic",
      directory: "/fixture/profile",
      database: "/fixture/cookies.sqlite",
    },
  ],
};
async function temporary(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "tot-browser-login-fixture-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function finished(importer: BrowserCookieImport) {
  for (let n = 0; n < 100; n++) {
    if (!["reading", "writing"].includes(importer.state.status)) return importer.state;
    await setImmediate();
  }
  throw new Error("Synthetic import did not settle");
}
function importFixture(
  overrides: Partial<ConstructorParameters<typeof BrowserCookieImport>[0]> = {},
) {
  const written: ImportedCookie[] = [];
  let flushes = 0;
  const importer = new BrowserCookieImport({
    discover: async () => [source],
    read: async () => ({ cookies: [cookie], skipped: 2 }),
    running: async () => false,
    storage: () => ({ status: "protected", backend: "test" }),
    confirm: async () => true,
    target: () => ({
      set: async (value) => {
        written.push(value);
      },
      flushStore: async () => {
        flushes++;
      },
    }),
    ...overrides,
  });
  return { importer, written, flushes: () => flushes };
}

test("discovery reads only synthetic metadata, returns opaque profiles, and rejects Chromium traversal and escaping symlinks", async (t) => {
  const root = await temporary(t);
  const chrome = join(root, ".config/google-chrome");
  await mkdir(join(chrome, "Default/Network"), { recursive: true });
  await writeFile(join(chrome, "Default/Network/Cookies"), "not read during discovery");
  await writeFile(
    join(chrome, "Local State"),
    JSON.stringify({
      profile: {
        info_cache: {
          Default: { name: "Person 1" },
          "../../outside": { name: "Escape" },
          Linked: { name: "Linked" },
        },
      },
    }),
  );
  await mkdir(join(root, "outside"));
  await writeFile(join(root, "outside/Cookies"), "outside");
  await symlink(join(root, "outside"), join(chrome, "Linked"));
  const sources = await discoverSources(root, "linux", {});
  assert.equal(sources.length, 1);
  assert.equal(sources[0].profiles.length, 1);
  const visible = publicSources(sources);
  assert.equal(visible[0].profiles[0].name, "Person 1");
  assert.match(visible[0].profiles[0].id, /^[a-f0-9]{24}$/);
  assert.equal(JSON.stringify(visible).includes(root), false);
  await symlink("foreign-host-123", join(chrome, "SingletonLock"));
  assert.equal(await sourceRunning(sources[0]), true);
});

test("Firefox discovery accepts explicit absolute custom profiles and rejects relative escapes", () => {
  assert.deepEqual(
    parseFirefoxProfiles(
      "[Profile0]\nName=Custom\nIsRelative=0\nPath=/custom/firefox\n[Profile1]\nPath=../../escape\n[Install123]\nDefault=ignored\n",
      "/home/fixture/.mozilla/firefox",
    ),
    [{ directory: "/custom/firefox", name: "Custom" }],
  );
});

test("read-only SQLite snapshot includes WAL cookies without changing the source; preserves host-only and Firefox expiry/scope", async (t) => {
  const root = await temporary(t);
  const path = join(root, "cookies.sqlite");
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  db.exec(
    "pragma journal_mode=WAL; pragma user_version=16; create table moz_cookies (host text,name text,value text,path text,expiry integer,isSecure integer,isHttpOnly integer,sameSite integer,originAttributes text)",
  );
  const insert = db.prepare("insert into moz_cookies values(?,?,?,?,?,?,?,?,?)");
  insert.run("example.test", "__Host-session", "synthetic", "/", 4102444800000, 1, 1, 0, "");
  insert.run(
    ".example.test",
    "container",
    "private",
    "/",
    4102444800000,
    1,
    1,
    1,
    "^userContextId=1",
  );
  const before = await readFile(path);
  const result = await withCookieSnapshot(path, (snapshot) =>
    readSqliteCookies(snapshot, "firefox", new AbortController().signal),
  );
  assert.equal(result.cookies.length, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.cookies[0].domain, undefined);
  assert.equal(result.cookies[0].expirationDate, 4102444800);
  assert.equal(result.cookies[0].sameSite, "unspecified");
  assert.deepEqual(await readFile(path), before);
  assert.equal(db.prepare("select count(*) as n from moz_cookies").get()?.n, 2);
});

test("Chromium CBC binding rejects another host and unsupported encryption", () => {
  const key = pbkdf2Sync("fixture", "saltysalt", 1, 16, "sha1");
  const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
  const encrypted = Buffer.concat([
    Buffer.from("v11"),
    cipher.update(
      Buffer.concat([
        createHash("sha256").update(".example.test").digest(),
        Buffer.from("fixture-value"),
      ]),
    ),
    cipher.final(),
  ]);
  assert.equal(decryptChromiumCookie(encrypted, key, ".example.test", 24), "fixture-value");
  assert.equal(decryptChromiumCookie(encrypted, key, ".different.test", 24), null);
  assert.equal(decryptChromiumCookie(Buffer.from("v20fixture"), key, ".example.test", 24), null);
  assert.deepEqual(cookieScope("example.test", "/", true), { url: "https://example.test/" });
  assert.deepEqual(cookieScope(".example.test", "/", true), {
    url: "https://example.test/",
    domain: ".example.test",
  });
});

test("Chromium counts partitioned, expired and unavailable encrypted cookies accurately", async (t) => {
  const root = await temporary(t);
  const db = new DatabaseSync(join(root, "Cookies"));
  t.after(() => db.close());
  db.exec(
    "create table meta(key text,value text); insert into meta values('version','24'); create table cookies(host_key text,name text,value text,encrypted_value blob,path text,expires_utc integer,is_secure integer,is_httponly integer,samesite integer,top_frame_site_key text)",
  );
  const put = db.prepare("insert into cookies values(?,?,?,?,?,?,?,?,?,?)");
  put.run("example.test", "valid", "fixture", Buffer.alloc(0), "/", 0, 1, 1, 1, "");
  put.run(
    "example.test",
    "partitioned",
    "fixture",
    Buffer.alloc(0),
    "/",
    0,
    1,
    1,
    1,
    "https://other.test",
  );
  put.run(
    "example.test",
    "expired",
    "fixture",
    Buffer.alloc(0),
    "/",
    11644473601000000,
    1,
    1,
    1,
    "",
  );
  put.run("example.test", "locked", "", Buffer.from("v11fixture"), "/", 0, 1, 1, 1, "");
  const result = await readSqliteCookies(db, "chromium", new AbortController().signal);
  assert.equal(result.cookies.length, 1);
  assert.equal(result.skipped, 3);
  assert.deepEqual(result.warnings, ["keyringUnavailable"]);
  // An unlocked keyring without this browser's key gets its own, accurate advice.
  const missing = await readSqliteCookies(db, "chromium", new AbortController().signal, {
    v10: Buffer.alloc(16),
    keyMissing: true,
  });
  assert.deepEqual(missing.warnings, ["browserKeyMissing"]);
});

test("Safari reader rejects malformed records and preserves synthetic secure/httpOnly cookies", () => {
  assert.throws(() => parseBinaryCookies(Buffer.from("cook")), CookieReadError);
  const strings = Buffer.from("example.test\0session\0/\0synthetic\0");
  const record = Buffer.alloc(56 + strings.length);
  record.writeUInt32LE(record.length);
  record.writeUInt32LE(5, 8);
  [56, 69, 77, 79].forEach((offset, i) => record.writeUInt32LE(offset, 16 + i * 4));
  strings.copy(record, 56);
  const page = Buffer.alloc(16 + record.length);
  page.writeUInt32LE(1, 4);
  page.writeUInt32LE(16, 8);
  record.copy(page, 16);
  const jar = Buffer.alloc(12);
  jar.write("cook");
  jar.writeUInt32BE(1, 4);
  jar.writeUInt32BE(page.length, 8);
  const parsed = parseBinaryCookies(Buffer.concat([jar, page]));
  assert.equal(parsed[0].value, "synthetic");
  assert.equal(parsed[0].domain, undefined);
  assert.equal(parsed[0].secure, true);
  assert.equal(parsed[0].httpOnly, true);
});

test("explicit import flushes the target, reports counts only, and replays an operation without duplicate writes", async () => {
  const fixture = importFixture();
  fixture.importer.start("firefox", "profile", "operation-1");
  const final = await finished(fixture.importer);
  assert.equal(final.status, "complete");
  if (!("result" in final)) throw new Error("Missing result");
  assert.deepEqual(final.result, {
    imported: 1,
    skipped: 2,
    failed: 0,
    persisted: true,
    warnings: [],
  });
  assert.equal(fixture.written[0], cookie);
  assert.equal(fixture.flushes(), 1);
  fixture.importer.start("firefox", "profile", "operation-1");
  assert.equal(fixture.written.length, 1);
  assert.equal(JSON.stringify(final).includes(cookie.value), false);
});

test("native confirmation rejection and a source reopened after confirmation perform no credential read", async () => {
  let reads = 0;
  for (const overrides of [{ confirm: async () => false }, { running: async () => true }]) {
    const fixture = importFixture({
      ...overrides,
      read: async () => {
        reads++;
        throw new Error("Must not read");
      },
    });
    fixture.importer.start("firefox", "profile", "operation-2");
    const state = await finished(fixture.importer);
    assert.ok(
      state.status === "cancelled" ||
        (state.status === "failed" && state.reason === "browserRunning"),
    );
    assert.equal(fixture.written.length, 0);
  }
  assert.equal(reads, 0);
});

test("invalid source and unprotected storage never reach the reader or cookie target", async () => {
  for (const overrides of [
    {},
    {
      storage: () => ({ status: "unavailable" as const, backend: "basic_text", message: "Locked" }),
    },
  ]) {
    const fixture = importFixture({
      ...overrides,
      read: async () => {
        throw new Error("Must not read");
      },
    });
    fixture.importer.start("unknown", "../../escape", "operation-3");
    const state = await finished(fixture.importer);
    assert.equal(state.status, "failed");
    if (state.status === "failed")
      assert.ok(["invalidSource", "storageUnavailable"].includes(state.reason));
    assert.equal(fixture.written.length, 0);
  }
});

test("cancellation during writing flushes existing copies and counts the remaining cookies", async () => {
  let fixture: ReturnType<typeof importFixture>;
  let written = 0;
  let flushed = false;
  fixture = importFixture({
    read: async () => ({ cookies: [cookie, cookie, cookie], skipped: 0 }),
    target: () => ({
      set: async () => {
        written++;
        fixture.importer.cancel("operation-4");
      },
      flushStore: async () => {
        flushed = true;
      },
    }),
  });
  fixture.importer.start("firefox", "profile", "operation-4");
  const state = await finished(fixture.importer);
  assert.equal(state.status, "cancelled");
  assert.equal(written, 1);
  assert.equal(flushed, true);
  if ("result" in state)
    assert.deepEqual(state.result, {
      imported: 1,
      skipped: 2,
      failed: 0,
      persisted: true,
      warnings: [],
    });
});

test("cookie rejection and flush failure cannot report a successful durable import or leak the underlying error", async () => {
  for (const failFlush of [false, true]) {
    const fixture = importFixture({
      target: () => ({
        set: async () => {
          if (!failFlush) throw Error("secret-cookie-value");
        },
        flushStore: async () => {
          throw Error("secret-key-value");
        },
      }),
    });
    fixture.importer.start("firefox", "profile", "operation-5");
    const state = await finished(fixture.importer);
    assert.equal(state.status, "failed");
    if (state.status === "failed") {
      assert.equal(state.reason, "writeFailed");
      assert.equal(state.result.persisted, !failFlush);
    }
    assert.equal(JSON.stringify(state).includes("secret-"), false);
  }
});

test("a few cookies the store refuses never fail an import that saved the rest", async () => {
  const fixture = importFixture({
    read: async () => ({
      cookies: [cookie, { ...cookie, name: "refused" }, { ...cookie, name: "kept" }],
      skipped: 0,
    }),
    target: () => ({
      set: async (value) => {
        if (value.name === "refused") throw Error("secret-cookie-value");
      },
      flushStore: async () => {},
    }),
  });
  fixture.importer.start("firefox", "profile", "operation-partial");
  const state = await finished(fixture.importer);
  assert.equal(state.status, "complete");
  if ("result" in state) {
    assert.equal(state.result.imported, 2);
    assert.equal(state.result.failed, 1);
    assert.equal(state.result.persisted, true);
  }
  assert.equal(JSON.stringify(state).includes("secret-"), false);
});

test("cookies from any browser are fitted to Chromium's write rules or skipped", () => {
  const plain: ImportedCookie = {
    ...cookie,
    name: "session",
    secure: false,
    url: "http://zen.test/",
  };
  // Firefox and Zen keep SameSite=None without Secure; Chromium refuses that combination.
  assert.equal(
    prepareImportedCookie({ ...plain, sameSite: "no_restriction" })?.sameSite,
    "unspecified",
  );
  assert.equal(
    prepareImportedCookie({ ...cookie, sameSite: "no_restriction" })?.sameSite,
    "no_restriction",
  );
  assert.equal(prepareImportedCookie(cookie), cookie);
  assert.equal(prepareImportedCookie({ ...cookie, domain: ".example.test" }), null);
  assert.equal(prepareImportedCookie({ ...cookie, path: "/app" }), null);
  assert.equal(prepareImportedCookie({ ...plain, name: "__Secure-id" }), null);
  assert.equal(prepareImportedCookie({ ...plain, value: "a;b" }), null);
  assert.equal(prepareImportedCookie({ ...plain, name: "bad\nname" }), null);
  assert.equal(prepareImportedCookie({ ...plain, name: "", value: "k=v" }), null);
  assert.equal(prepareImportedCookie({ ...plain, value: "tab\tok" })?.value, "tab\tok");
});

test("Linux preserves recognized desktop selection and restricts overrides to protected backends", () => {
  assert.equal(linuxPasswordStore({ XDG_CURRENT_DESKTOP: "KDE", KDE_SESSION_VERSION: "6" }), null);
  assert.equal(linuxPasswordStore({ XDG_CURRENT_DESKTOP: "GNOME:Hyprland" }), null);
  assert.equal(linuxPasswordStore({ XDG_CURRENT_DESKTOP: "LXQt:GNOME" }), "gnome-libsecret");
  assert.equal(linuxPasswordStore({ XDG_CURRENT_DESKTOP: "Hyprland" }), "gnome-libsecret");
  assert.equal(linuxPasswordStore({ TOT_LINUX_PASSWORD_STORE: "kwallet6" }), "kwallet6");
  assert.throws(() => linuxPasswordStore({}, "basic"), /Plaintext storage is disabled/);
  assert.throws(() => linuxPasswordStore({ TOT_LINUX_PASSWORD_STORE: "auto" }), /accept only/);
  assert.equal(storageCapability("linux", "basic_text", true).status, "unavailable");
  assert.equal(storageCapability("linux", "gnome_libsecret", false).status, "unavailable");
  assert.equal(storageCapability("linux", "kwallet6", true).status, "protected");
});

test("Zen profiles are discovered on Mac and Linux using the Firefox reader without importing cookies", async (t) => {
  for (const [platform, path] of [
    ["darwin", "Library/Application Support/zen"],
    ["linux", ".config/zen"],
    ["linux", ".zen"],
    ["linux", ".var/app/app.zen_browser.zen/zen"],
  ] as const) {
    const home = await temporary(t),
      root = join(home, path),
      profile = join(root, "Profiles/default");
    await mkdir(profile, { recursive: true });
    await writeFile(
      join(root, "profiles.ini"),
      "[Profile0]\nName=Default (release)\nIsRelative=1\nPath=Profiles/default\n",
    );
    await writeFile(join(profile, "cookies.sqlite"), "synthetic discovery marker");
    const sources = await discoverSources(home, platform, {});
    const zen = sources.find((row) => row.name.startsWith("Zen"));
    assert.equal(zen?.engine, "firefox");
    assert.equal(zen?.profiles[0]?.name, "Default (release)");
    assert.equal(JSON.stringify(publicSources(sources)).includes(home), false);
    assert.equal(
      await readFile(join(profile, "cookies.sqlite"), "utf8"),
      "synthetic discovery marker",
    );
  }
});

test("Mac protected browsing accepts the available async keychain provider when legacy OSCrypt is unavailable", async () => {
  const storage = {
    isEncryptionAvailable: () => false,
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => "basic_text",
  };
  assert.deepEqual(await initializeBrowserStorage("darwin", storage), {
    status: "protected",
    backend: "keychain",
  });
  assert.equal(
    (await initializeBrowserStorage("linux", { ...storage, isEncryptionAvailable: () => true }))
      .status,
    "unavailable",
    "a plaintext Linux backend remains blocked",
  );
  assert.equal(
    (
      await initializeBrowserStorage("darwin", {
        ...storage,
        isAsyncEncryptionAvailable: async () => false,
      })
    ).status,
    "unavailable",
  );
});

test("site import copies only cookies usable on the confirmed hostname", async () => {
  const site = "login.example.test";
  const exact = { ...cookie, url: `https://${site}/` };
  const at = (name: string, host: string, domain?: string): ImportedCookie => ({
    ...cookie,
    name,
    domain,
    url: `https://${host}/`,
  });
  const parent = at("shared", "example.test", ".example.test");
  const { importer, written, flushes } = importFixture({
    confirm: async (browser, profile, confirmedSite) => {
      assert.equal(browser, "Firefox");
      assert.equal(profile, "Synthetic");
      assert.equal(confirmedSite, site);
      return true;
    },
    read: async () => ({
      cookies: [
        exact,
        parent,
        at("parent-host-only", "example.test"),
        at("sibling", "dashboard.example.test", ".dashboard.example.test"),
        at("child", "child.login.example.test"),
        at("lookalike", "notexample.test", ".notexample.test"),
        at("public-suffix", "test", ".test"),
      ],
      skipped: 10,
    }),
  });
  assert.throws(
    () => importer.startSite("firefox", "profile", "invalid", "http://example.test"),
    /HTTPS/,
  );
  assert.throws(
    () => importer.startSite("firefox", "profile", "invalid", "https://user:pass@example.test"),
    /HTTPS/,
  );
  importer.startSite("firefox", "profile", "site", "https://LOGIN.example.test/account?skip=1");
  const result = await finished(importer);
  assert.equal(result.status, "complete");
  assert.equal("result" in result && result.result.site, site);
  assert.equal("result" in result && result.result.skipped, 0);
  assert.deepEqual(written, [exact, parent]);
  assert.equal(flushes(), 1);
});

test("if the selected site has no cookies, the import does not fall back to the whole profile", async () => {
  const { importer, written, flushes } = importFixture();
  importer.startSite("firefox", "profile", "empty-site", "elsewhere.test");
  const result = await finished(importer);
  assert.equal(result.status, "complete");
  assert.equal("result" in result && result.result.imported, 0);
  assert.deepEqual(written, []);
  assert.equal(flushes(), 0);
});
