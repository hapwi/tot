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
