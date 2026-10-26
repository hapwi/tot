import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Maximize2Icon } from "@/components/icons";
import { useChatAsset } from "./assets";
import { useDirectChat } from "./chat-context";
import {
  publishedHtmlReference,
  htmlRenderFrameHeight,
  readHtmlRenderContentHeight,
  readHtmlRenderLinkRequest,
  readHtmlRenderImageRequest,
  readHtmlRenderKeyDown,
  htmlRenderShortcutsMessage,
  htmlRenderResult,
  type HtmlRenderReference,
} from "@/lib/chat/visual";
import { nativeColorTokens } from "@/lib/native-theme";
import { usePreferences } from "@/components/preferences";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { TurnItem } from "@/lib/chat/projection";

function Document({
  reference,
  expanded = false,
}: {
  reference: HtmlRenderReference;
  expanded?: boolean;
}) {
  const { url, error } = useChatAsset({
    _tag: "attachment",
    attachmentId: reference.attachmentId,
    fileName: `${reference.title.replace(/[\\/:*?"<>|]/g, " ")}.html`,
    mimeType: "text/html",
    disposition: "inline",
  });
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [width, setWidth] = useState(728);
  const [contentHeight, setContentHeight] = useState<number>();
  const [image, setImage] = useState<{ src: string; name: string } | null>(null);
  const { prefs } = usePreferences();
  const theme = () => {
    const styles = getComputedStyle(document.documentElement);
    return {
      appearance: document.documentElement.classList.contains("dark") ? "dark" : "light",
      variables: Object.fromEntries(
        [...nativeColorTokens, "font-sans", "font-mono", "radius"].map((token) => [
          `--${token}`,
          styles.getPropertyValue(`--${token}`).trim(),
        ]),
      ),
    };
  };
  const [fragment] = useState(() => `#t3-theme=${encodeURIComponent(JSON.stringify(theme()))}`);
  const postTheme = () => {
    const value = theme();
    frame.current?.contentWindow?.postMessage(
      {
        jsonrpc: "2.0",
        method: "ui/notifications/host-context-changed",
        params: { theme: value.appearance, styles: { variables: value.variables } },
      },
      "*",
    );
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    frame.current?.contentWindow?.postMessage(
      htmlRenderShortcutsMessage(
        [{ key: "j", metaKey: mac, ctrlKey: !mac, shiftKey: false, altKey: false }],
        [],
      ),
      "*",
    );
  };
  useLayoutEffect(() => {
    const receive = (event: MessageEvent) => {
      const element = frame.current;
      if (!element || event.source !== element.contentWindow) return;
      const height = readHtmlRenderContentHeight(event.data);
      if (height !== undefined) setContentHeight(height);
      if (document.activeElement !== element || navigator.userActivation?.isActive === false)
        return;
      const link = readHtmlRenderLinkRequest(event.data);
      if (link) {
        window.open(link.url, "_blank", "noopener,noreferrer");
        element.contentWindow?.postMessage(htmlRenderResult(link.id), "*");
      }
      const image = readHtmlRenderImageRequest(event.data);
      if (image) setImage(image);
      const key = readHtmlRenderKeyDown(event.data);
      if (
        key &&
        key.key.toLowerCase() === "j" &&
        (key.metaKey || key.ctrlKey) &&
        !key.shiftKey &&
        !key.altKey
      )
        element.dispatchEvent(
          new KeyboardEvent("keydown", { ...key, bubbles: true, cancelable: true }),
        );
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);
  useEffect(() => {
    if (!box.current) return;
    const resize = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    resize.observe(box.current);
    return () => resize.disconnect();
  }, []);
  useEffect(() => {
    postTheme();
    const observer = new MutationObserver(postTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    return () => observer.disconnect();
  }, [prefs.theme, prefs.color]);
  return (
    <div ref={box} className="w-full">
      {url ? (
        <iframe
          ref={frame}
          src={`${url}${fragment}`}
          title={reference.title}
          sandbox="allow-scripts allow-forms"
          className="w-full border-0"
          style={{
            height: expanded ? "76dvh" : htmlRenderFrameHeight(reference, width, contentHeight),
          }}
          onLoad={postTheme}
        />
      ) : (
        <p role="status" className="p-4 text-sm text-muted-foreground">
          {error ?? "Loading visual…"}
        </p>
      )}
      <Dialog
        open={!!image}
        onOpenChange={(open) => {
          if (!open) setImage(null);
        }}
      >
        <DialogContent className="max-h-[94dvh] max-w-[96vw] overflow-auto">
          <DialogTitle>{image?.name ?? "Image"}</DialogTitle>
          {image && (
            <img
              src={image.src}
              alt={image.name}
              referrerPolicy="no-referrer"
              className="max-h-[80dvh] w-full object-contain"
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function PublishedVisual({
  item,
  sourceThreadId,
}: {
  item: TurnItem;
  sourceThreadId: string;
}) {
  const session = useDirectChat()!;
  const [reference, setReference] = useState(() =>
    publishedHtmlReference(item.type === "dynamic_tool" ? item.output : null),
  );
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (reference) return;
    let active = true;
    void session.thread.rpc
      .request("orchestration.getTurnItem", { threadId: sourceThreadId, itemId: item.id })
      .then(({ item: full }) => {
        if (!active) return;
        const result = publishedHtmlReference(full?.type === "dynamic_tool" ? full.output : null);
        if (result) setReference(result);
        else setError("This visual is unavailable.");
      })
      .catch(() => {
        if (active) setError("This visual could not load.");
      });
    return () => {
      active = false;
    };
  }, [session, item.id, sourceThreadId, reference]);
  if (!reference)
    return (
      <p role="status" className="py-3 text-sm text-muted-foreground">
        {error ?? "Loading visual…"}
      </p>
    );
  return (
    <section className="relative my-3">
      <Document reference={reference} />
      <Dialog>
        <DialogTrigger asChild>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={`Expand ${reference.title}`}
            className="absolute top-2 right-2 bg-background"
          >
            <Maximize2Icon />
          </Button>
        </DialogTrigger>
        <DialogContent className="max-w-[96vw] sm:max-w-[96vw]">
          <DialogTitle>{reference.title}</DialogTitle>
          <Document reference={reference} expanded />
        </DialogContent>
      </Dialog>
    </section>
  );
}
