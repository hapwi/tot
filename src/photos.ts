import type { T3 } from './t3.ts';
import { mkdirSync, writeFileSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { MAX_PHOTO_BYTES, MAX_PHOTO_COUNT, MAX_TOTAL_PHOTO_BYTES } from './photo-limits.ts';
import type { Store } from './store.ts';

const formats = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
export const photoView = (photo) => ({ id: photo.id, type: photo.type ?? 'image', name: photo.name, mimeType: photo.mimeType, sizeBytes: photo.sizeBytes, url: `/api/photo?id=${photo.id}` });

export async function uploadPhoto(t3: T3, store: Store       , directory: string        , mimeType: string|undefined                  , name: string        , bytes: string|NodeJS.ArrayBufferView<ArrayBufferLike>|number[]|Buffer<ArrayBuffer>                                                                             , providerSessionId = null) {
  const type = mimeType?.startsWith('image/') ? 'image' : 'file';
  mimeType ||= 'application/octet-stream';
  if (!bytes.length || bytes.length > (type === 'image' ? MAX_PHOTO_BYTES : 50 * 1024 * 1024) || (type === 'image' && !formats[mimeType])) throw new Error('T3 accepts prepared PNG, JPEG, WebP or GIF images up to 10 MiB, and files up to 50 MiB.');
  const valid = mimeType === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    : mimeType === 'image/jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    : mimeType === 'image/webp' ? bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
    : /^GIF8[79]a/.test(bytes.toString('ascii', 0, 6));
  if (type === 'image' && !valid) throw new Error('The photo bytes do not match its image format.');
  name = String(name || `photo.${formats[mimeType]}`).replace(/[\x00-\x1f/\\]/g, '_').slice(0, 180);
  let prepared;
  if (!providerSessionId) {
    prepared = await t3.call('t3_attachment_prepare_upload', { upload: { type, name, mimeType, sizeBytes: bytes.length } });
    const endpoint = t3.connection().endpoint;
    const url = new URL(prepared.relativeUrl, endpoint);
    if (!prepared.relativeUrl.startsWith('/') || url.origin !== new URL(endpoint).origin) throw new Error('T3 returned an invalid upload address.');
    try {
      const response = await t3.fetch(url, { method: 'POST', redirect: 'error', headers: { 'content-type': mimeType }, body: bytes, signal: AbortSignal.timeout(5 * 60_000) });
      if (!response.ok) throw new Error(`T3 photo upload failed (${response.status}). Your photo is kept in the draft; retry the upload.`);
    } catch (error) {
      // Only this app's newly minted, unsent pending upload can be released here.
      try { await t3.call('t3_attachment_discard', { attachmentId: prepared.attachmentId }); } catch { /* T3 sweeps pending uploads after expiry. */ }
      throw error;
    }
  }
  const id = randomUUID();
  mkdirSync(join(directory, 'photos'), { recursive: true, mode: 0o700 });
  const path = join(directory, 'photos', `${id}.${formats[mimeType] ?? 'bin'}`);
  writeFileSync(path, bytes, { mode: 0o600 });
  const owner = providerSessionId ? { providerSessionId } : { attachmentId: prepared.attachmentId, environmentId: t3.connection().environmentId, credentialId: t3.connection().credentialId };
  const photo = { id, type, path, name, mimeType, sizeBytes: bytes.length, uploadedAt: Date.now(), ...owner };
  store.set(`photo:${id}`, photo);
  return photoView(photo);
}

export function pendingPhotos(store: Store       , ids, t3: T3, providerSessionId = null) {
  if (!Array.isArray(ids) || ids.length > MAX_PHOTO_COUNT || new Set(ids).size !== ids.length) throw new Error(`Attach at most ${MAX_PHOTO_COUNT} images.`);
  const photos = ids.map(id => {
    const photo = store.get(`photo:${id}`);
    const owned = photo?.providerSessionId ? photo.providerSessionId === providerSessionId : Boolean(photo?.credentialId && photo.credentialId === t3.connection()?.credentialId);
    if (!photo || photo.claimed || !owned || Date.now() - photo.uploadedAt > 23 * 3600000) throw new Error('This photo upload expired or was already sent. Attach it again.');
    return photo;
  });
  if (photos.filter(photo => photo.type !== 'file').reduce((total, photo) => total + photo.sizeBytes, 0) > MAX_TOTAL_PHOTO_BYTES) throw new Error('T3 accepts up to 80 MiB of images per message. Remove some images or send them separately.');
  return photos;
}

export async function discardPhoto(t3: T3, store: Store       , id: string        , providerSessionId = null) {
  const photo = store.get(`photo:${id}`);
  if (!photo) return;
  if (photo.providerSessionId) {
    if (photo.claimed || photo.providerSessionId !== providerSessionId) throw new Error('Only your own unsent photo upload can be removed.');
  } else {
    if (photo.environmentId && t3.roles) t3 = t3.roles.forEnvironment(photo.environmentId);
    if (photo.claimed || !photo.credentialId || photo.credentialId !== t3.connection()?.credentialId) throw new Error('Only your own unsent photo upload can be removed.');
    await t3.call('t3_attachment_discard', { attachmentId: photo.attachmentId });
  }
  store.set(`photo:${id}`, null);
  try { unlinkSync(photo.path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

export function photoBytes(store: Store       , id: string|null             ) {
  const photo = store.get(`photo:${id}`);
  if (!photo) throw new Error('Photo not found.');
  return { mimeType: photo.mimeType, type: photo.type ?? 'image', name: photo.name, bytes: readFileSync(photo.path) };
}
