import test from "node:test";
import assert from "node:assert/strict";
import { ImageMenu } from "../desktop/image-menu.ts";

test("chat image menus copy pixels and save the original blob only after a user action", () => {
  const copies: number[][] = [],
    downloads: string[] = [];
  const contents = {
    isDestroyed: () => false,
    copyImageAt: (x: number, y: number) => copies.push([x, y]),
    downloadURL: (url: string) => downloads.push(url),
  };
  const menu = new ImageMenu(() => assert.fail("Unexpected download failure"));
  const url = "blob:http://127.0.0.1:4317/generated-image";
  const items = menu.items(contents, {
    mediaType: "image",
    hasImageContents: true,
    srcURL: url,
    x: 42,
    y: 81,
  });
  assert.equal(menu.consume(url, contents), false);
  (items[0]!.click as () => void)();
  assert.deepEqual(copies, [[42, 81]]);
  assert.deepEqual(downloads, []);
  (items[1]!.click as () => void)();
  assert.deepEqual(downloads, [url]);
  assert.equal(menu.consume(url, { ...contents }), false, "another renderer cannot use this grant");
  assert.equal(menu.consume("blob:http://127.0.0.1:4317/other", contents), false);
  assert.equal(menu.consume(url, contents), true);
  assert.equal(menu.consume(url, contents), false, "the download grant is single-use");
  assert.deepEqual(
    menu.items(contents, { mediaType: "none", hasImageContents: false, srcURL: "", x: 0, y: 0 }),
    [],
  );
});

test("a failed save revokes its grant and closed renderers do nothing", () => {
  let failures = 0,
    closed = false;
  const contents = {
    isDestroyed: () => closed,
    copyImageAt: () => assert.fail("closed renderer"),
    downloadURL: () => {
      throw new Error("Download unavailable");
    },
  };
  const menu = new ImageMenu(() => failures++);
  const params = {
    mediaType: "image" as const,
    hasImageContents: true,
    srcURL: "data:image/png;base64,fixture",
    x: 0,
    y: 0,
  };
  const items = menu.items(contents, params);
  (items[1]!.click as () => void)();
  assert.equal(failures, 1);
  assert.equal(menu.consume(params.srcURL, contents), false);
  closed = true;
  (items[0]!.click as () => void)();
  (items[1]!.click as () => void)();
  assert.equal(failures, 1);
});
