import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { attachmentRelativePath } from "../attachmentStore.ts";
import { publicAssistantImages, persistAssistantImages, resolveAssistantImages } from "./assistantImages.ts";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cD2kAAAAASUVORK5CYII=";
const dataUrl = `data:image/png;base64,${PNG}`;
const tool = {
  type: "dynamicToolCall" as const,
  tool: "exec",
  status: "completed",
  arguments: "generatedImage(result)",
  success: true,
  contentItems: [{ type: "inputImage", imageUrl: dataUrl }],
};

describe("public assistant images", () => {
  it("accepts explicit public generation but leaves inspection images in tool activity", () => {
    assert.equal(publicAssistantImages(tool).length, 1);
    assert.equal(publicAssistantImages({ ...tool, arguments: "image(screenshot)" }).length, 0);
    assert.equal(publicAssistantImages({ ...tool, success: false }).length, 0);
    assert.equal(publicAssistantImages({ ...tool, status: "inProgress" }).length, 0);
    assert.equal(
      publicAssistantImages({ type: "imageGeneration", status: "completed", result: PNG }).length,
      1,
    );
  });
  it("rejects filesystem URLs, remote URLs, SVG and malformed or oversized bytes", () => {
    for (const imageUrl of [
      "file:///private/image.png",
      "https://example.com/image.png",
      "data:image/svg+xml;base64,PHN2Zy8+",
      "data:image/png;base64,SGVsbG8=",
      `data:image/png;base64,${"A".repeat(14_000_001)}`,
    ]) {
      assert.equal(
        publicAssistantImages({ ...tool, contentItems: [{ type: "inputImage", imageUrl }] }).length,
        0,
      );
    }
  });
  it.effect("recovers only completed images from the current Codex thread", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      const dir = `${home}/generated_images/thread`;
      yield* fs.makeDirectory(dir, { recursive: true });
      const savedPath = `${dir}/image.png`;
      yield* fs.writeFile(savedPath, Buffer.from(PNG, "base64"));
      const item = { type: "imageGeneration" as const, status: "completed", result: "", savedPath };
      const load = (input = item, thread = "thread") =>
        Effect.promise(() => resolveAssistantImages(input, thread, home));
      const images = yield* load();
      assert.equal(images.length, 1);
      assert.equal(Buffer.from(images[0]!.bytes).toString("base64"), PNG);
      assert.equal((yield* load({ ...item, result: PNG })).length, 1);
      assert.equal((yield* load(item, "other")).length, 0);
      assert.equal((yield* load({ ...item, status: "cancelled" })).length, 0);
      yield* fs.symlink(savedPath, `${dir}/link.png`);
      assert.equal((yield* load({ ...item, savedPath: `${dir}/link.png` })).length, 0);
      yield* fs.writeFileString(savedPath, "not an image");
      assert.equal((yield* load()).length, 0);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.effect("persists immutable owned metadata and bytes across repeat delivery", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "tot-assistant-images-",
      });
      const input = {
        threadId: ThreadId.make("tot-chat:image-owner"),
        messageId: "public-image",
        attachmentsDir,
        images: publicAssistantImages(tool),
        fileSystem,
      };
      const first = yield* persistAssistantImages(input);
      const second = yield* persistAssistantImages(input);
      assert.deepEqual(first, second);
      assert.deepEqual(
        first.map((image) => ({
          type: image.type,
          name: image.name,
          mimeType: image.mimeType,
          sizeBytes: image.sizeBytes,
        })),
        [
          {
            type: "image",
            name: "Generated image.png",
            mimeType: "image/png",
            sizeBytes: Buffer.from(PNG, "base64").length,
          },
        ],
      );
      assert.deepEqual(
        Buffer.from(
          yield* fileSystem.readFile(`${attachmentsDir}/${attachmentRelativePath(first[0]!)}`),
        ),
        Buffer.from(PNG, "base64"),
      );
      const other = yield* persistAssistantImages({
        ...input,
        threadId: ThreadId.make("tot-chat:another-instance"),
      });
      assert.notEqual(other[0]!.id, first[0]!.id);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
