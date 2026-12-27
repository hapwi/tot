// Compares what the native apps call and display with a Tot checkout's own source.
// Usage: node Tests/check-contract.mjs [path-to-tot-checkout]   (default: this checkout)
// It reads the checkout and never changes it. Exit status 1 means the client and backend disagree.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tot = process.argv[2] ?? join(root, '..', '..');
const read = path => readFileSync(join(tot, path), 'utf8');
const swift = dir => readdirSync(dir).flatMap(name => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? swift(path) : path.endsWith('.swift') ? [path] : [];
});
const sources = [...swift(join(root, 'Shared')), ...swift(join(root, 'iOS'))].map(path => [path, readFileSync(path, 'utf8')]);
const failures = [];
const fail = message => failures.push(message);

const pairing = read('backend/blood/pairing.blood');
let server = read('backend/blood/main.blood') + read('backend/blood/live_server.blood');
for (const [module, register] of [['parity_http', 'parity_routes'], ['environment_auth', 'environment_auth_routes'], ['desktop_browser', 'desktop_browser_routes']]) {
  if (server.includes(`${register}(mut b)?`)) server += read(`backend/blood/${module}.blood`);
}
const routes = new Map();
for (const [, method, route, id] of server.matchAll(/b\.add(?:_stream)?\(\.(Get|Post),\s*"([^"]+)",\s*(\d+)u32\)/g)) {
  routes.set(`${method.toUpperCase()} ${route}`, id);
}
const grants = pairing.match(/fn scopes\(control: bool\)([\s\S]*?)\n\}/)?.[1] ?? '';
const scopes = new Set([...grants.matchAll(/list\.push\("([^"]+)"\)/g)].map(m => m[1]));
const guard = pairing.match(/let allowed = match req\.route_id\(\) \{([\s\S]*?)_ => false/)?.[1] ?? '';
const allowed = new Map();
const arms = guard.split(/^\s*(\d+(?:\s*\|\s*\d+)*)\s*=>/gm);
for (let i = 1; i < arms.length; i += 2) {
  const ids = arms[i], rule = arms[i + 1];
  const required = [...rule.matchAll(/"((?:\w+:\w+)|read)"/g)].map(m => m[1]);
  if (rule.includes('scopes(true)')) required.push(...scopes);
  for (const id of ids.split(/\s*\|\s*/)) allowed.set(id, required);
}
const calls = [];
for (const [path, text] of sources) {
  for (const m of text.matchAll(/\.(get|getData|setting|post|postResult|events)\(\s*"(\/api\/[A-Za-z0-9/_-]+)/g)) calls.push([m[1].startsWith('post') ? 'POST' : 'GET', m[2], path]);
  for (const m of text.matchAll(/model\.change\("(\/api\/providers\/[a-z-]+)"/g)) calls.push(['POST', m[1], path]);
  if (/\.events\s*\{|api\.events/.test(text)) calls.push(['GET', '/api/events', path]);
  if (path.endsWith('/ComposerDraft.swift')) {
    for (const match of text.matchAll(/"(\/api\/(?:message(?:\/context)?|act-as\/(?:photo-)?message))"/g))
      calls.push(['POST', match[1], path]);
  }
  if (/request\("\/api\/events"\)/.test(text)) calls.push(['GET', '/api/events', path]);
  if (/request\("\/api\/photos"/.test(text)) calls.push(['POST', '/api/photos', path]);
  for (const m of text.matchAll(/"(\/api\/(?:photo|media))\?/g)) calls.push(['GET', m[1], path]);
}
const unique = new Map(calls.map(([method, route, file]) => [`${method} ${route}`, [method, route, file]]));
for (const [method, route] of unique.values()) {
  const id = routes.get(`${method} ${route}`);
  if (!id) fail(`${method} ${route} has no registered host route`);
  const required = allowed.get(id);
  if (!required?.length) fail(`${method} ${route} has no paired-device grant`);
  else if (method === 'GET' && !required.includes('read')) fail(`GET ${route} requires more than read access`);
  else for (const scope of required) if (!scopes.has(scope)) fail(`${route} needs ungranted scope ${scope}`);
}
for (const route of ['/api/state', '/api/events', '/api/messages', '/api/agent', '/api/message', '/api/preferences']) {
  if (![...unique.values()].some(([, r]) => r === route)) fail(`The client no longer calls ${route}; update this check if that is intended`);
}
for (const token of ['tot-pairing-v1', 'x-tot-instance', 'x-tot-request', '/pairing/exchange', 'deviceLabel']) {
  if (!`${pairing}${server}`.toLowerCase().includes(token.toLowerCase())) fail(`The backend no longer mentions ${token}`);
}

// The agent dock now consumes the same agents projection bundled in /api/state.
if (!sources.some(([path, text]) => path.endsWith('BackendState.swift') && text.includes('forKey: .agents')))
  fail('The client no longer decodes the state agents projection');

const preferences = read('backend/blood/preferences.blood');
const { appearances, colors } = JSON.parse(preferences.match(/r#"(\{"appearances":.*?\})"#/)?.[1] ?? '{}');
if (!appearances?.length || !colors?.length) throw new Error('Missing Blood companion choices.');
const swiftAppearance = sources.find(([path]) => path.endsWith('CompanionAppearance.swift'))?.[1];
if (!swiftAppearance) fail('CompanionAppearance.swift is missing');
const swiftCaseList = swiftAppearance.match(/case ([a-z, ]+)\n/)?.[1];
if (!swiftCaseList) fail('Swift appearance cases are missing');
const swiftCases = swiftCaseList.split(',').map(v => v.trim());
if (JSON.stringify(appearances) !== JSON.stringify(swiftCases)) fail(`Appearances differ: backend ${appearances}, client ${swiftCases}`);
const defaultAppearance = preferences.match(/IN \(SELECT id FROM shapes\) THEN .*? ELSE '(\w+)'/)?.[1];
if (!defaultAppearance) fail("Backend default appearance is missing");
if (!swiftAppearance.includes(`?? .${defaultAppearance}`)) fail(`Default appearance ${defaultAppearance} is not the client fallback`);
const swiftAccent = sources.find(([path]) => path.endsWith('CompanionAccent.swift'))?.[1];
if (!swiftAccent) fail('CompanionAccent.swift is missing');
// The host accepts stable IDs. The actual artwork, filters and labels live in Swift.
const palette = [...swiftAccent.matchAll(/CompanionAccent\(id: "(\w+)", label: "[^"]+", hex: 0x[0-9A-F]{6}, hue: [-\d.]+, saturation: [\d.]+, brightness: [\d.]+\)/g)].map(m => m[1]);
if (JSON.stringify(colors) !== JSON.stringify(palette)) fail(`Accents differ: backend ${colors}, client ${palette}`);
const checked = unique.size;
if (failures.length) {
  console.error(`Contract check against ${tot} found ${failures.length} problem(s):\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`Contract check against ${tot}: ${checked} API calls, pairing allowlist and scopes, ${appearances.length} appearances and ${palette.length} accents match`);
