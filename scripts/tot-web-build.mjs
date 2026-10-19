import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdir, readdir, cp, symlink, rename, lstat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
const exec = promisify(execFile), root = resolve(import.meta.dirname, '..'), vendor = join(root, 'vendor/tot-chat');
const hash = value => createHash('sha256').update(value).digest('hex');
const pin = JSON.parse(await readFile(join(vendor, 'SOURCE.json'), 'utf8'));
const sourceCommit = (await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
const sourceDirty = Boolean((await exec('git', ['status', '--porcelain'], { cwd: root })).stdout.trim());
if (process.argv.includes('--activate')) {
  const artifact = JSON.parse(await readFile(join(root, 'out/tot-web-artifact.json'), 'utf8'));
  if (sourceDirty || artifact.sourceDirty || artifact.sourceCommit !== sourceCommit || artifact.upstreamCommit !== pin.commit) throw new Error('Activate only the exact clean native client build.');
  for (const [name, digest] of Object.entries(artifact.files)) if (hash(await readFile(join(artifact.distribution, name))) !== digest) throw new Error('The native client package changed.');
  const target = join(root, 'out/tot-native-web'), next = `${target}.next-${process.pid}`;
  await symlink(artifact.distribution, next);
  try { const info = await lstat(target); if (!info.isSymbolicLink()) await rename(target, `${target}.backup-${Date.now()}`); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  await rename(next, target);
  console.log('Activated the verified native T3 web client.');
  process.exit(0);
}
for (const [name, digest] of [[pin.archive, pin.sha256], [pin.webArchive, pin.webSha256]]) if (hash(await readFile(join(vendor, name))) !== digest) throw new Error('The pinned T3 source archive changed.');
const patch = await readFile(join(vendor, 'web-client.patch'));
const extension = await readFile(join(vendor, 'web/TotResultCards.tsx'));
const revision = hash(Buffer.concat([patch, extension]));
const directory = join(root, 'out/tot-web-source', `${pin.commit}-${revision.slice(0, 16)}`);
await mkdir(directory, { recursive: true });
if (!(await readdir(directory)).length) {
  for (const name of [pin.archive, pin.webArchive]) await exec('tar', ['-xzf', join(vendor, name), '-C', directory]);
  await exec('patch', ['--batch', '--forward', '-p1', '-i', join(vendor, 'web-client.patch')], { cwd: directory });
  await mkdir(join(directory, 'apps/web/src/tot'), { recursive: true });
  await writeFile(join(directory, 'apps/web/src/tot/TotResultCards.tsx'), extension);
  await writeFile(join(directory, 'tot-web-source.json'), JSON.stringify({ revision, upstreamCommit: pin.commit }));
} else if (JSON.parse(await readFile(join(directory, 'tot-web-source.json'), 'utf8')).revision !== revision) throw new Error('Preserve the incomplete native web staging directory.');
const env = { ...process.env, CI: '1' };
for (const key of Object.keys(env)) if (/^(T3_|T3CODE_|TOT_CHAT_GATEWAY|VITE_)/.test(key)) delete env[key];
Object.assign(env, { VITE_TOT_CHAT: '1', TOT_APP_SOURCE: join(root, 'web/src'), T3CODE_WEB_SOURCEMAP: '0' });
const run = (command, args, cwd) => new Promise((resolve, reject) => { const child = spawn(command, args, { cwd, env, stdio: 'inherit' }); child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error(`Native client build exited ${code}.`))); });
const manager = process.env.PNPM_BIN ?? 'pnpm';
await run(manager.endsWith('.mjs') || manager.endsWith('.cjs') ? process.execPath : manager, [...(/\.[cm]js$/.test(manager) ? [manager] : []), '--config.manage-package-manager-versions=false', '--config.package-manager-strict=false', '--filter', '@t3tools/web...', 'install', '--frozen-lockfile', '--ignore-scripts'], directory);
await run(join(directory, 'node_modules/.bin/vp'), ['build'], join(directory, 'apps/web'));
const distribution = join(root, 'out/tot-web-package', `${sourceCommit}-${revision.slice(0, 16)}`);
try { await lstat(distribution); throw new Error('Preserve the existing immutable native client package.'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
await cp(join(directory, 'apps/web/dist'), distribution, { recursive: true });
const files = {};
for (const name of (await readdir(distribution, { recursive: true })).sort()) if ((await lstat(join(distribution, name))).isFile()) files[name] = hash(await readFile(join(distribution, name)));
await writeFile(join(root, 'out/tot-web-artifact.json'), JSON.stringify({ sourceCommit, sourceDirty, upstreamCommit: pin.commit, webArchiveSha256: pin.webSha256, revision, distribution, files }, null, 2) + '\n');
console.log(`Native T3 web client packaged from ${pin.commit}; source ${sourceCommit}${sourceDirty ? ' (local changes)' : ''}.`);
