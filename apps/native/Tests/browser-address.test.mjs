// Mirrors BrowserAddress loopback classification. swiftc is not required to run this.
// The Swift checks in ComposerChecks.swift cover the same cases when a toolchain is present.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../Shared/Domain/BrowserAddress.swift"),
  "utf8",
);

function normalizedHost(host) {
  let name = host.toLowerCase();
  if (name.startsWith("[") && name.endsWith("]") && name.length >= 2) name = name.slice(1, -1);
  if (name.endsWith(".")) name = name.slice(0, -1);
  return name;
}

function isLoopbackHost(host) {
  const name = normalizedHost(host);
  if (name === "localhost" || name === "::1") return true;
  if (name.endsWith(".localhost")) {
    const prefix = name.slice(0, -".localhost".length);
    if (prefix.length > 0 && !prefix.endsWith(".")) return true;
  }
  const parts = name.split(".");
  if (parts.length !== 4) return false;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (!/^[0-9]+$/.test(part)) return false;
    const value = Number(part);
    if (!Number.isSafeInteger(value) || value > 255) return false;
    if (index === 0 && value !== 127) return false;
  }
  return true;
}

function isUnspecifiedIPv4(host) {
  return normalizedHost(host) === "0.0.0.0";
}

function inputHost(value) {
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    if (end !== -1) return value.slice(1, end);
  }
  const end = value.search(/[:/?#]/);
  return end === -1 ? value : value.slice(0, end);
}

/** Scheme and phone-loopback decision for the same inputs BrowserAddress.parse accepts. */
export function classifyBrowserAddress(value) {
  value = value.trim();
  const looksLocal = /^(localhost|\[[0-9a-fA-F:]+\]|[0-9]+(?:\.[0-9]+){3})(:[0-9]+)?(?:[/?#].*)?$/.test(value);
  const looksHost = /^[^\s/:]+\.[^\s/:]+(?::[0-9]+)?(?:[/?#].*)?$/.test(value);
  const hostPort = /^[^/?#:@\s]+:[0-9]+(?:[/?#]|$)/.test(value);
  const explicitWeb = value.toLowerCase().startsWith("https://") || value.toLowerCase().startsWith("http://");
  if (!explicitWeb && !looksLocal && !looksHost && !hostPort) return { scheme: "https", loopback: false };
  const host = explicitWeb ? inputHost(value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")) : inputHost(value);
  const loopback = isLoopbackHost(host);
  const scheme = explicitWeb
    ? value.slice(0, value.indexOf(":")).toLowerCase()
    : loopback || isUnspecifiedIPv4(host) || hostPort || (looksHost && /:[0-9]+/.test(value))
      ? "http"
      : "https";
  return { scheme, loopback };
}

test("iOS address parser requires a host-label boundary for loopback", () => {
  assert.equal(source.includes(String.raw`localhost(?:\.|:|$)`), false);
  assert.equal(source.includes(String.raw`127\.|\[::1\]|0\.0\.0\.0`), false);
  assert.match(source, /isLoopbackHost\(host\) \|\| isUnspecifiedIPv4\(host\)/);
  assert.match(source, /isLoopbackHost\(url\.host \?\? ""\)/);

  const cases = [
    ["127.example.com", "https", false],
    ["localhost.example.com", "https", false],
    ["0.0.0.0.example.com", "https", false],
    ["127.0.0.1.example.com", "https", false],
    ["127.0.0.256", "https", false],
    ["127.example.com:8080", "http", false],
    ["localhost.example.com:443", "http", false],
    ["127.0.0.1", "http", true],
    ["127.1.2.3", "http", true],
    ["127.0.0.1:3000", "http", true],
    ["127.0.0.1/path", "http", true],
    ["[::1]", "http", true],
    ["[::1]:3000", "http", true],
    ["localhost", "http", true],
    ["localhost:3000/path", "http", true],
    ["foo.localhost", "http", true],
    ["Foo.LOCALHOST", "http", true],
    ["a.b.localhost", "http", true],
    ["0.0.0.0", "http", false],
    ["0.0.0.0:8080", "http", false],
    ["0.0.0.0/status", "http", false],
    ["example.com", "https", false],
    ["example.com:443", "http", false],
    ["dashboard.builtbypete.dev", "https", false],
    ["haplinux:3000", "http", false],
    ["computer.tailnet.ts.net", "https", false],
    ["8.8.8.8", "https", false],
    ["http://localhost:3000", "http", true],
    ["https://127.0.0.1", "https", true],
    ["https://127.example.com", "https", false],
    ["http://0.0.0.0:9", "http", false],
  ];
  for (const [input, scheme, loopback] of cases) {
    assert.deepEqual(classifyBrowserAddress(input), { scheme, loopback }, input);
  }
});
