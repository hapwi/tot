import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';

const exec = promisify(execFile);
const root = resolve(import.meta.dirname, '..');
const vendor = join(root, 'vendor/tot-chat');
const pin = JSON.parse(await readFile(join(vendor, 'SOURCE.json'), 'utf8'));
const archive = join(vendor, pin.archive);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
if (hash(await readFile(archive)) !== pin.sha256) throw new Error('The pinned T3 fork source archive changed.');
const patches = (await readdir(join(vendor, 'patches'))).filter(name => name.endsWith('.patch')).sort();
const patchBytes = await Promise.all(patches.map(name => readFile(join(vendor, 'patches', name))));
const patchHash = hash(Buffer.concat(patchBytes));
const directory = join(root, 'out/tot-chat-source', `${pin.commit}-${patchHash.slice(0, 16)}`);
await mkdir(directory, { recursive: true });
const marker = join(directory, 'tot-chat-source.json');
let staged;
try { staged = JSON.parse(await readFile(marker, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
if (!staged) {
  if ((await readdir(directory)).length) throw new Error('An incomplete fork build directory was preserved.');
  await exec('tar', ['-xzf', archive, '-C', directory]);
  for (const patch of patches) await exec('patch', ['--batch', '--forward', '-p1', '-i', join(vendor, 'patches', patch)], { cwd: directory });
  await writeFile(marker, JSON.stringify({ upstreamCommit: pin.commit, archiveSha256: pin.sha256, patchSha256: patchHash }, null, 2) + '\n');
} else if (staged.archiveSha256 !== pin.sha256 || staged.patchSha256 !== patchHash) throw new Error('Fork source staging identity changed.');

const run = (command, args, cwd) => new Promise((resolve, reject) => {
  const env = { ...process.env, CI: '1' };
  for (const key of Object.keys(env)) if (/^(T3_|T3CODE_|TOT_CHAT_GATEWAY)/.test(key)) delete env[key];
  const child = spawn(command, args, { cwd, env, stdio: 'inherit' });
  child.on('error', reject);
  child.on('exit', code => code === 0 ? resolve() : reject(new Error(`Tot Chat packaging exited ${code}.`)));
});
// Frozen upstream dependencies only. Lifecycle, test, lint and typecheck scripts do not run.
await run('pnpm', ['--config.manage-package-manager-versions=false', '--config.package-manager-strict=false', '--filter', 't3...', 'install', '--frozen-lockfile', '--ignore-scripts'], directory);
const server = join(directory, 'apps/server');
await run(join(directory, 'node_modules/.bin/vp'), ['pack'], server);
const entry = join(server, 'dist/bin.mjs');
const sourceCommit = (await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
const sourceDirty = Boolean((await exec('git', ['status', '--porcelain'], { cwd: root })).stdout.trim());
const distribution = join(server, 'dist');
const files = {};
for (const name of (await readdir(distribution, { recursive: true })).sort()) if ((await stat(join(distribution, name))).isFile()) files[name] = hash(await readFile(join(distribution, name)));
const artifact = { distribution, files, distributionSha256: hash(Buffer.from(JSON.stringify(files))), product: 'Tot Chat', version: '0.4.0', entry, node: process.execPath, upstreamCommit: pin.commit, archiveSha256: pin.sha256, patchSha256: patchHash, entrySha256: hash(await readFile(entry)), lockSha256: hash(await readFile(join(directory, 'pnpm-lock.yaml'))), sourceCommit, sourceDirty, sourceDirectory: directory, platform: process.platform, arch: process.arch };
await writeFile(join(root, 'out/tot-chat-artifact.json'), JSON.stringify(artifact, null, 2) + '\n');
console.log(JSON.stringify(artifact, null, 2));
