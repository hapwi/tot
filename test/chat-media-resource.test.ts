import test from "node:test";
import assert from "node:assert/strict";
import { chatMediaResource } from "../web/src/lib/chat/media.ts";
import { inlineChatImageLinks } from "../web/src/lib/chat/image-links.ts";

test("thread images resolve absolute, relative and file URL paths on their owning Tot host", () => {
  for (const [source, path] of [
    ["/tmp/panel.png", "/tmp/panel.png"],
    ["screens/panel.png", "screens/panel.png"],
    ["file:///tmp/panel%20mobile.png", "/tmp/panel mobile.png"],
    ["C:\\screens\\panel.png", "C:\\screens\\panel.png"],
  ]) {
    assert.deepEqual(chatMediaResource(source, "tot-chat:main"), {
      _tag: "media-file",
      threadId: "tot-chat:main",
      path,
    });
  }
});
test("thread images never turn remote, executable or malformed URLs into local files", () => {
  for (const source of [
    "https://example.com/image.png",
    "//other-host/image.png",
    "file://other-host/image.png",
    "javascript:alert(1)",
    "data:image/png;base64,abc",
    "file:///tmp/%zz.png",
    "/tmp/bad\u0000.png",
  ])
    assert.equal(chatMediaResource(source, "thread"), null, source);
  assert.equal(chatMediaResource("/tmp/panel.png", ""), null);
});

test("a screenshot file link in an assistant reply becomes an image on the owning host", () => {
  const tree = {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          { type: "text", value: "Here’s the " },
          {
            type: "link",
            url: "/tmp/nicolette-card-ui/actual-mobile-record-payment.png",
            children: [
              { type: "text", value: "mobile " },
              { type: "strong", children: [{ type: "text", value: "Record payment screenshot" }] },
            ],
          },
          { type: "text", value: ". It shows the saved-card option." },
        ],
      },
    ],
  };
  inlineChatImageLinks()(tree);
  const image = tree.children[0].children[1];
  assert.deepEqual(image, {
    type: "image",
    url: "/tmp/nicolette-card-ui/actual-mobile-record-payment.png",
    alt: "mobile Record payment screenshot",
  });
  assert.deepEqual(chatMediaResource(image.url!, "tot-chat:main"), {
    _tag: "media-file",
    threadId: "tot-chat:main",
    path: "/tmp/nicolette-card-ui/actual-mobile-record-payment.png",
  });
  assert.equal(tree.children[0].children[0].value, "Here’s the ");
});

test("an image followed by its download link produces one preview and keeps the link", () => {
  const image = { type: "image", url: "/tmp/Tot launch.png", alt: "Tot launch" };
  const link = {
    type: "link",
    url: "file:///tmp/Tot%20launch.png",
    children: [{ type: "text", value: "Download the image" }],
  };
  const other = {
    type: "link",
    url: "/different/Tot launch.png",
    children: [{ type: "text", value: "Another image" }],
  };
  const tree = { type: "root", children: [image, link, other] };
  inlineChatImageLinks()(tree);
  assert.deepEqual(tree.children[0], image);
  assert.deepEqual(tree.children[1], link);
  assert.equal(
    tree.children[2]?.type,
    "image",
    "matching filenames in different folders stay distinct",
  );
});

test("image-link projection preserves web links, documents, code and already linked images", () => {
  const tree = {
    type: "root",
    children: [
      ...[
        "https://example.com/shot.png",
        "//other-host/shot.png",
        "file://other-host/shot.png",
        "javascript:shot.png",
        "/tmp/report.pdf",
        "#shot.png",
      ].map((url) => ({ type: "link", url, children: [{ type: "text", value: "Link" }] })),
      { type: "code", value: "[Screenshot](/tmp/example.png)" },
      { type: "inlineCode", value: "[Screenshot](/tmp/example.png)" },
      { type: "image", url: "/tmp/already.png", alt: "Already shown" },
      {
        type: "link",
        url: "/tmp/full.png",
        children: [{ type: "image", url: "/tmp/thumb.png", alt: "Thumbnail" }],
      },
    ],
  };
  const original = structuredClone(tree);
  inlineChatImageLinks()(tree);
  assert.deepEqual(tree, original);
});

test("local screenshot links support file URLs and relative project paths", () => {
  const tree = {
    type: "root",
    children: ["file:///tmp/mobile%20shot.PNG", "screens/mobile.webp"].map((url) => ({
      type: "link",
      url,
      children: [{ type: "text", value: "Screenshot" }],
    })),
  };
  inlineChatImageLinks()(tree);
  assert.deepEqual(
    tree.children.map((node) => node.type),
    ["image", "image"],
  );
  assert.equal(chatMediaResource(tree.children[0].url, "thread")?.path, "/tmp/mobile shot.PNG");
});
