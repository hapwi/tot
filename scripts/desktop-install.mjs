import { cp, mkdir, readFile, writeFile, rename, chmod, access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
const root = resolve(import.meta.dirname, '..');
const artifact = JSON.parse(await readFile(`${root}/out/desktop-artifact.json`));
await access(join(artifact.path, 'tot'));
const data = process.env.XDG_DATA_HOME ?? join(homedir(), '.local/share');
const base = join(data, 'tot-desktop');
const destination = join(base, `app-${Date.now()}`);
const bins = join(homedir(), '.local/bin'), applications = join(data, 'applications');
await mkdir(bins, { recursive: true }); await mkdir(applications, { recursive: true });
const launcher = join(bins, 'tot-desktop');
let previous = null;
try { previous = await readFile(launcher, 'utf8'); } catch {}
if (previous && !previous.includes('# Tot managed desktop launcher')) throw new Error('An unrelated tot-desktop launcher already exists. Preserve it before installing.');
const entry = join(applications, 'tot-desktop.desktop');
let oldEntry; try { oldEntry = await readFile(entry, 'utf8'); } catch {}
if (oldEntry && !oldEntry.includes('X-Tot-Managed=true')) throw new Error('An unrelated Tot desktop entry already exists.');
await mkdir(base, { recursive: true });
await cp(artifact.path, destination, { recursive: true });
if (previous) await writeFile(`${launcher}.backup-${Date.now()}`, previous, { mode: 0o700 });
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
const staged = `${launcher}.next`;
await writeFile(staged, `#!/bin/sh\n# Tot managed desktop launcher\nexec env -u ELECTRON_RUN_AS_NODE ${quote(join(destination, 'tot'))} "$@"\n`, { mode: 0o755 });
await chmod(staged, 0o755); await rename(staged, launcher);
if (oldEntry) await writeFile(`${entry}.backup-${Date.now()}`, oldEntry, { mode: 0o600 });
await writeFile(`${entry}.next`, `[Desktop Entry]\nType=Application\nName=Tot\nComment=Your local developer workbench\nExec="${launcher.replaceAll('"', '\\"')}"\nIcon=${join(destination, 'resources/app/icon.png')}\nTerminal=false\nCategories=Development;IDE;\nStartupWMClass=tot-desktop\nX-Tot-Managed=true\n`, { mode: 0o644 });
await rename(`${entry}.next`, entry);
console.log(JSON.stringify({ destination, launcher, entry, service: artifact.service }, null, 2));
