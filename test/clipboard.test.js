import test from 'node:test';
import assert from 'node:assert/strict';
import { clipboardImages, distinctImages } from '../web/src/lib/clipboard-images.ts';

test('clipboard supports item-only screenshots and deduplicates overlapping files by bytes', async () => {
  const file = new File(['image'], 'Screenshot.png', { type: 'image/png' });
  const duplicate = new File(['image'], 'image.png', { type: 'image/png' });
  const items = [{ kind: 'file', type: 'image/png', getAsFile: () => file }];
  assert.deepEqual(clipboardImages({ items, files: [] }), [file]);
  assert.deepEqual(await distinctImages(clipboardImages({ items, files: [duplicate] })), [file]);
  const second = new File(['different'], 'Screenshot.png', { type: 'image/png' });
  assert.equal((await distinctImages([file, duplicate, second])).length, 2);
  assert.deepEqual(clipboardImages({ items: [{ kind: 'string', type: 'text/plain' }], files: [] }), []);
});
