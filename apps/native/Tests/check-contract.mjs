// Compares what the native apps call and display with a Tot checkout's own source.
// Usage: node Tests/check-contract.mjs [path-to-tot-checkout]   (default: /home/hapwi/github/tot)
// It reads the checkout and never changes it. Exit status 1 means the client and backend disagree.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tot = process.argv[2] ?? '/home/hapwi/github/tot';
const read = path => readFileSync(join(tot, path), 'utf8');
const swift = dir => readdirSync(dir).flatMap(name => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? swift(path) : path.endsWith('.swift') ? [path] : [];
});
const sources = [...swift(join(root, 'Shared')), ...swift(join(root, 'iOS'))].map(path => [path, readFileSync(path, 'utf8')]);
const failures = [];
const fail = message => failures.push(message);

const pairing = read(existsTs('src/pairing.ts') ? 'src/pairing.ts' : 'src/pairing.js');
const server = read(existsTs('src/server.ts') ? 'src/server.ts' : 'src/server.js');
function existsTs(path) { try { readFileSync(join(tot, path)); return true; } catch { return false; } }

const reads = new Set([...pairing.slice(pairing.indexOf('const reads')).split(']')[0].matchAll(/"(\/api\/[^"]+)"|'(\/api\/[^']+)'/g)].map(m => m[1] ?? m[2]));
const writes = Object.fromEntries([...pairing.slice(0, pairing.indexOf('const reads')).matchAll(/["'](\/api\/[^"']+)["']:\s*["']([^"']+)["']/g)].map(m => [m[1], m[2]]));
const scopes = new Set([...pairing.slice(pairing.indexOf('PAIRING_SCOPES'), pairing.indexOf('];', pairing.indexOf('PAIRING_SCOPES'))).matchAll(/["']([^"']+)["']/g)].map(m => m[1]));

const environmentApi = existsTs('src/environment-api.ts') ? read('src/environment-api.ts') : '';
const environmentActions = new Set([...environmentApi.matchAll(/case "([a-z-]+)":/g)].map(m => '/api/environments/' + m[1]));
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
  const environmentRoute = server.includes('handleEnvironmentRequest(') &&
    (method === 'POST' ? environmentActions.has(route) : environmentApi.includes(`pathname === "${route}"`));
  if (!environmentRoute && !server.includes(`"${route}"`) && !server.includes(`'${route}'`)) fail(`${method} ${route} has no route in the Tot server`);
  if (method === 'GET' && !reads.has(route)) fail(`GET ${route} is not on the paired-device read allowlist`);
  if (method === 'POST') {
    if (!writes[route]) fail(`POST ${route} is not on the paired-device write allowlist`);
    else if (!scopes.has(writes[route])) fail(`POST ${route} needs scope ${writes[route]}, which pairing does not grant`);
  }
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

const companion = read('src/shared/companion.ts');
const appearanceList = companion.match(/appearances = \[([^\]]*)\]/)?.[1];
if (!appearanceList) fail("Backend appearance declarations are missing");
const appearances = [...appearanceList.matchAll(/"([^"]+)"/g)].map(m => m[1]);
const swiftAppearance = sources.find(([path]) => path.endsWith('CompanionAppearance.swift'))?.[1];
if (!swiftAppearance) fail('CompanionAppearance.swift is missing');
const swiftCaseList = swiftAppearance.match(/case ([a-z, ]+)\n/)?.[1];
if (!swiftCaseList) fail('Swift appearance cases are missing');
const swiftCases = swiftCaseList.split(',').map(v => v.trim());
if (JSON.stringify(appearances) !== JSON.stringify(swiftCases)) fail(`Appearances differ: backend ${appearances}, client ${swiftCases}`);
const defaultAppearance = companion.match(/defaultAppearance: Appearance = "([^"]+)"/)?.[1];
if (!defaultAppearance) fail("Backend default appearance is missing");
if (!swiftAppearance.includes(`?? .${defaultAppearance}`)) fail(`Default appearance ${defaultAppearance} is not the client fallback`);
const swiftAccent = sources.find(([path]) => path.endsWith('CompanionAccent.swift'))?.[1];
if (!swiftAccent) fail('CompanionAccent.swift is missing');
const palette = [...companion.matchAll(/^\s+(\w+): \{\s*label: "([^"]+)",\s*accent: "#([0-9a-fA-F]{6})",\s*filter: "([^"]+)"/gm)];
for (const [, id, label, hex, filter] of palette) {
  const hue = Number(filter.match(/hue-rotate\((-?[\d.]+)deg\)/)?.[1] ?? 0);
  const saturation = Number(filter.match(/saturate\(([\d.]+)\)/)?.[1] ?? 1);
  const brightness = Number(filter.match(/brightness\(([\d.]+)\)/)?.[1] ?? 1);
  const row = swiftAccent.split('\n').find(line => line.includes(`id: "${id}"`));
  const expected = `label: "${label}", hex: 0x${hex.toUpperCase()}, hue: ${hue}, saturation: ${saturation}, brightness: ${brightness})`;
  if (!row?.includes(expected)) fail(`Accent ${id} differs from the backend palette (${expected})`);
}
if (palette.length !== (swiftAccent.match(/CompanionAccent\(id:/g) ?? []).length) fail(`Accent count differs: backend ${palette.length}`);

const checked = unique.size;
if (failures.length) {
  console.error(`Contract check against ${tot} found ${failures.length} problem(s):\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`Contract check against ${tot}: ${checked} API calls, pairing allowlist and scopes, ${appearances.length} appearances and ${palette.length} accents match`);
