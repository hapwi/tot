import { open, realpath, readdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve, relative, isAbsolute, sep, extname } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const MAX_TEXT = 1024 * 1024;
const MAX_IMAGE = 16 * 1024 * 1024;
const hidden = new Set(['.git', '.t3', 'node_modules', '.next', '.cache', 'dist', 'build', '.ssh', '.gnupg', '.aws', '.local']);
const denied = name => hidden.has(name) || /^\.env(?:\.|$)/i.test(name) || /(?:^|[._-])(?:credentials|secrets?|private[-_]?key)(?:[._-]|$)/i.test(name) || /\.(pem|key|p12|pfx|keystore)$/i.test(name) || /^id_(rsa|ed25519|ecdsa)(\.|$)/.test(name);
const imageTypes = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.ico': 'image/x-icon', '.svg': 'image/svg+xml' };
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
export const workbenchCapabilities = { files: 'local-read-only', changes: 'local-read-only', terminal: 'unavailable', preview: 'desktop-only', previewAutomation: 'not-exposed-by-external-t3', limits: 'Reads authorized registered project roots on this machine, not remote T3 files or agent worktrees. Secret/runtime/build paths and symlink escapes are excluded. Text/diffs are bounded to 1 MiB. T3 continues to own agent execution and its own preview automation.' };
function inside(root, target) {
  const path = relative(root, target);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
}
export function relativePath(value = '') {
  if (typeof value !== 'string' || value.length > 4096 || value.includes('\0') || value.includes('\\') || isAbsolute(value) || /^[a-z]:/i.test(value)) fail('Use a relative project path.');
  const parts = value.split('/').filter(part => part && part !== '.');
  if (parts.some(part => part === '..' || denied(part))) fail('This path is outside the project browser’s allowed files.', 403);
  return parts.join('/');
}
async function projectPath(store, projectId, requestedPath) {
  const connection = store.get('connection'), discovery = store.get('discovery');
  if (!connection || discovery?.environmentId !== connection.environmentId) fail('Refresh the T3 connection before browsing project files.', 403);
  const project = discovery.projects?.find(project => project.id === projectId);
  if (!project?.workspaceRoot || !isAbsolute(project.workspaceRoot)) fail('This project has no authorized local root.', 403);
  const path = relativePath(requestedPath);
  let root, target;
  try { root = await realpath(project.workspaceRoot); target = await realpath(resolve(root, path)); }
  catch { fail('This project path is not available on the Tot host.', 404); }
  if (!inside(root, target) || relative(root, target).split(sep).some(denied)) fail('Symlinks cannot escape the authorized project or expose excluded files.', 403);
  return { root, target, path, projectId };
}
export async function projectFiles(store, projectId, path = '') {
  const location = await projectPath(store, projectId, path);
  let entries;
  try { entries = await readdir(location.target, { withFileTypes: true }); }
  catch { fail('Choose an available project directory.', 404); }
  entries = entries.filter(entry => !denied(entry.name) && (entry.isDirectory() || entry.isFile()));
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  return { projectId, path: location.path, entries: entries.slice(0, 500).map(entry => ({ name: entry.name, path: [location.path, entry.name].filter(Boolean).join('/'), kind: entry.isDirectory() ? 'directory' : 'file' })), truncated: entries.length > 500 };
}
async function fileBytes(store, projectId, path) {
  const location = await projectPath(store, projectId, path);
  const handle = await open(location.target, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const actual = await realpath(`/proc/self/fd/${handle.fd}`);
    if (!inside(location.root, actual) || relative(location.root, actual).split(sep).some(denied)) fail('This file moved outside the project.', 403);
    const stat = await handle.stat();
    if (!stat.isFile()) fail('Choose a regular file.');
    const mimeType = imageTypes[extname(location.path).toLowerCase()];
    const limit = mimeType ? MAX_IMAGE : MAX_TEXT;
    if (mimeType && stat.size > limit) fail('This image exceeds the 16 MiB project preview limit.');
    const bytes = Buffer.alloc(Math.min(stat.size, limit));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    return { ...location, sizeBytes: stat.size, mimeType, bytes: bytes.subarray(0, bytesRead), truncated: stat.size > bytesRead };
  } finally { await handle.close(); }
}
export async function projectFile(store, projectId, path) {
  const file = await fileBytes(store, projectId, path);
  const base = { projectId, path: file.path, sizeBytes: file.sizeBytes, truncated: file.truncated };
  if (file.mimeType) return { ...base, kind: 'image', mimeType: file.mimeType, url: `/api/workbench/content?${new URLSearchParams({ projectId, path: file.path })}` };
  if (file.bytes.includes(0)) return { ...base, kind: 'unsupported' };
  try { return { ...base, kind: 'text', text: new TextDecoder('utf-8', { fatal: true }).decode(file.bytes, { stream: file.truncated }) }; }
  catch { return { ...base, kind: 'unsupported' }; }
}
export async function projectContent(store, projectId, path) {
  const file = await fileBytes(store, projectId, path);
  if (!file.mimeType) fail('Only project images can be read through this route.');
  return { bytes: file.bytes, mimeType: file.mimeType };
}
const git = (root, args) => exec('git', ['-C', root, '-c', 'core.fsmonitor=false', ...args], { timeout: 5000, maxBuffer: MAX_TEXT + 65536, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
function statusName(xy) {
  if (xy === '??') return 'untracked';
  if (xy.includes('U') || ['AA', 'DD'].includes(xy)) return 'conflicted';
  if (xy.includes('R')) return 'renamed';
  if (xy.includes('C')) return 'copied';
  if (xy.includes('D')) return 'deleted';
  if (xy.includes('A')) return 'added';
  return 'modified';
}
export async function projectChanges(store, projectId, path) {
  const location = await projectPath(store, projectId, '');
  const requested = path == null ? null : relativePath(path);
  const [{ stdout: status }, { stdout: branch }] = await Promise.all([git(location.root, ['status', '--porcelain=v1', '-z', '--untracked-files=normal']), git(location.root, ['branch', '--show-current'])]);
  const parts = status.split('\0').filter(Boolean), files = [];
  for (let i = 0; i < parts.length; i++) {
    const xy = parts[i].slice(0, 2), file = parts[i].slice(3), previousPath = /[RC]/.test(xy) ? parts[++i] : undefined;
    try { relativePath(file); if (previousPath) relativePath(previousPath); } catch { continue; }
    files.push({ path: file, status: statusName(xy), ...(previousPath ? { previousPath } : {}) });
  }
  const result = { projectId, branch: branch.trim() || '(detached)', files: files.slice(0, 1000), truncated: files.length > 1000 };
  if (requested != null) {
    if (!files.some(file => file.path === requested)) fail('Choose a changed file from this project.');
    if (files.find(file => file.path === requested)?.status === 'untracked') result.diff = 'Untracked file. Open Files to inspect its contents.';
    else {
      let diff;
      try { ({ stdout: diff } = await git(location.root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=3', 'HEAD', '--', requested])); }
      catch (error) { if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') { diff = error.stdout ?? ''; result.truncated = true; } else throw error; }
      result.diff = diff.slice(0, MAX_TEXT); result.truncated ||= diff.length > MAX_TEXT;
    }
  }
  return result;
}
