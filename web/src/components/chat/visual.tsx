import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Maximize2Icon } from "@/components/icons";
import { useChatAsset } from "./assets";
import { useDirectChat } from "./chat-context";
import {
  publishedHtmlReference,
  isPublishedHtmlItem,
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
import { appHtmlRenderTheme } from "../../../../src/shared/visual-theme.ts";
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
  const { url, error, retry } = useChatAsset({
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
    const dark = document.documentElement.classList.contains("dark");
    const active = appHtmlRenderTheme(
      dark ? prefs.darkPalette : prefs.lightPalette,
      dark ? "dark" : "light",
    );
    return {
      ...active,
      variables: {
        ...active.variables,
        ...Object.fromEntries(
          [
            ...nativeColorTokens,
            "font-sans",
            "font-mono",
            "radius",
            "accent-surface",
            "accent-surface-foreground",
            "success",
            "success-foreground",
            "warning",
            "warning-foreground",
            "info",
            "info-foreground",
            "code-background",
            "code-foreground",
          ].flatMap((token) => {
            const value = styles.getPropertyValue(`--${token}`).trim();
            const role =
              token === "accent"
                ? "accent-surface"
                : token === "accent-foreground"
                  ? "accent-surface-foreground"
                  : token;
            return value ? [[`--${role}`, value]] : [];
          }),
        ),
      },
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
      attributeFilter: ["class", "style", "data-tot-light-theme", "data-tot-dark-theme"],
    });
    return () => observer.disconnect();
  }, [prefs.theme, prefs.color, prefs.lightPalette, prefs.darkPalette]);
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
        <div role="status" className="flex items-center gap-2 py-3 text-sm text-muted-foreground">
          <span>{error ? "This visualization couldn't load." : "Loading visualization…"}</span>
          {error && (
            <Button variant="ghost" size="sm" onClick={retry}>
              Retry
            </Button>
          )}
        </div>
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
  const inline = publishedHtmlReference(item.type === "dynamic_tool" ? item.output : null);
  const [loaded, setLoaded] = useState<HtmlRenderReference>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const reference = inline ?? loaded;
  useEffect(() => {
    if (reference) return;
    let active = true;
    void session.thread.rpc
      .request("orchestration.getTurnItem", { threadId: sourceThreadId, itemId: item.id })
      .then(({ item: full }) => {
        if (!active) return;
        const result =
          full?.type === "dynamic_tool" && isPublishedHtmlItem(full)
            ? publishedHtmlReference(full.output)
            : undefined;
        if (result) setLoaded(result);
        else setFailed(true);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [session, item.id, sourceThreadId, reference, attempt]);
  if (!reference)
    return (
      <div role="status" className="flex items-center gap-2 py-3 text-sm text-muted-foreground">
        <span>{failed ? "This visualization couldn't load." : "Loading visualization…"}</span>
        {failed && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setFailed(false);
              setAttempt(attempt + 1);
            }}
          >
            Retry
          </Button>
        )}
      </div>
    );
  return (
    <section className="my-3" aria-label={reference.title}>
      <Dialog>
        <div className="mb-1 flex justify-end">
          <DialogTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={`Expand ${reference.title}`}>
              <Maximize2Icon />
            </Button>
          </DialogTrigger>
        </div>
        <Document reference={reference} />
        <DialogContent className="max-w-[96vw] sm:max-w-[96vw]">
          <DialogTitle>{reference.title}</DialogTitle>
          <Document reference={reference} expanded />
        </DialogContent>
      </Dialog>
    </section>
  );
}
