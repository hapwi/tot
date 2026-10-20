import { readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

export function localWorkerConnection(connection: { endpoint: string|URL; }                           ) {
  try {
    const endpoint = new URL(connection?.endpoint);
    return endpoint.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname);
  } catch { return false; }
}

export async function localProviderDirectory(source: unknown         , connection: { environmentId: string; }                            ) {
  if (!connection || source.environment?.environmentId !== connection.environmentId) return null;
  if (!localWorkerConnection(connection)) return null;
  if (!source.keybindingsConfigPath || !isAbsolute(source.keybindingsConfigPath)) return null;
  try {
    const directory = await realpath(dirname(source.keybindingsConfigPath));
    return (await readFile(join(directory, 'environment-id'), 'utf8')).trim() === connection.environmentId ? directory : null;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) return null;
    throw error;
  }
}
