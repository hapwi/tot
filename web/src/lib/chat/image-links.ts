import { chatMediaResource } from "./media.ts";

type Node = {
  type: string;
  url?: string;
  value?: string;
  alt?: string;
  children?: Node[];
};

const label = (node: Node): string => node.value ?? node.children?.map(label).join("") ?? "";

/** Assistant file links use the same authenticated host media path as Markdown images.
 * Leave documents, remote links, code and already-linked images as authored.
 */
export function inlineChatImageLinks() {
  return (tree: Node) => {
    const shown = new Set<string>();
    const imagePath = (url: string) => {
      const resource = chatMediaResource(url, "chat-image-link");
      return resource && typeof resource.path === "string" ? resource.path : null;
    };
    const collect = (node: Node) => {
      if (node.type === "image" && node.url) {
        const path = imagePath(node.url);
        if (path) shown.add(path);
      }
      node.children?.forEach(collect);
    };
    collect(tree);
    const visit = (node: Node) => {
      if (!node.children || node.type === "link" || node.type === "image") return;
      node.children = node.children.map((child) => {
        const url = typeof child.url === "string" ? child.url : "";
        if (
          child.type === "link" &&
          url &&
          !/^[?#]/.test(url) &&
          !child.children?.some((item) => item.type === "image")
        ) {
          const resource = chatMediaResource(url, "chat-image-link");
          if (
            resource &&
            typeof resource.path === "string" &&
            /\.(?:png|jpe?g|webp|gif|avif)$/i.test(resource.path) &&
            !shown.has(resource.path)
          ) {
            shown.add(resource.path);
            return { type: "image", url, alt: label(child) || "Image" };
          }
        }
        visit(child);
        return child;
      });
    };
    visit(tree);
  };
}

const GENERATED_ATTACHMENT = /^Generated image(?: \d+)?\.(?:png|jpe?g|webp|gif|avif)$/i;
const GENERATED_FILE = /(?:^|[\\/])generated_images[\\/].+\.(?:png|jpe?g|webp|gif|avif)$/i;

/** Ids of generated-image attachments that the message text already previews inline.
 * A relay can carry the same generated image twice: as a link or image to the provider's
 * generated_images file and as the attachment the host persisted. Pair them in order so the
 * image previews once; every other attachment, including additional generated images, still
 * previews, and paired attachments stay available as files.
 */
export function inlineGeneratedImageAttachments(
  text: string,
  attachments: readonly { id: string; name: string; type: string }[],
): Set<string> {
  const generated = attachments.filter(
    (attachment) => attachment.type === "image" && GENERATED_ATTACHMENT.test(attachment.name),
  );
  if (!generated.length || !text) return new Set();
  const prose = text.replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/g, "").replace(/`[^`\n]*`/g, "");
  const paths = new Set<string>();
  for (const match of prose.matchAll(/!?\[[^\]\n]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    const resource = chatMediaResource(match[1]!, "chat-image-link");
    const path = resource && typeof resource.path === "string" ? resource.path : null;
    if (path && GENERATED_FILE.test(path)) paths.add(path);
  }
  return new Set(generated.slice(0, paths.size).map((attachment) => attachment.id));
}
