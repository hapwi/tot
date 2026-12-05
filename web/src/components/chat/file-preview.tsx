import { lazy, Suspense, useEffect, useMemo, useState, type ComponentType, type SVGProps } from "react";

import {
  Csv01Icon,
  Doc01Icon,
  File01Icon,
  FileCodeIcon,
  FileZipIcon,
  Image01Icon,
  MusicNote01Icon,
  Pdf02Icon,
  Ppt01Icon,
  Txt01Icon,
  Video01Icon,
  Xls01Icon,
} from "@/components/icons";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { SourceView } from "@/components/workbench/code-view";
import { SurfaceState } from "@/components/workbench/surface-state";
import { useChatAsset } from "@/hooks/use-chat-asset";
import {
  extensionOf,
  fileKind,
  formatBytes,
  kindLabel,
  kindTone,
  parseDelimited,
  previewable,
  type FileKind,
} from "@/lib/file-kinds";
import { useResource } from "@/hooks/use-resource-url";
import { FileDownload } from "@/components/file-download";
import { cn } from "@/lib/utils";

const PdfPreview = lazy(() => import("./pdf-preview"));
const MAX_TEXT = 2 * 1024 * 1024;

export type FileAttachment = {
  id: string;
  name: string;
  mimeType: string;
  type: string;
  sizeBytes?: number | null;
};

const kindIcon: Record<FileKind, ComponentType<SVGProps<SVGSVGElement>>> = {
  pdf: Pdf02Icon,
  image: Image01Icon,
  video: Video01Icon,
  audio: MusicNote01Icon,
  markdown: Txt01Icon,
  csv: Csv01Icon,
  json: FileCodeIcon,
  html: FileCodeIcon,
  code: FileCodeIcon,
  text: Txt01Icon,
  sheet: Xls01Icon,
  doc: Doc01Icon,
  slides: Ppt01Icon,
  archive: FileZipIcon,
  other: File01Icon,
};

export function FileTile({ kind, className }: { kind: FileKind; className?: string }) {
  const Icon = kindIcon[kind];
  return (
    <span aria-hidden className={cn("flex size-10 shrink-0 items-center justify-center rounded-lg", kindTone[kind], className)}>
      <Icon className="size-5" />
    </span>
  );
}

/** A file in the conversation: what it is at a glance, and one click to open it inside Tot. */
export function FileCard({ attachment, source, className }: { attachment: FileAttachment; source?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const kind = fileKind(attachment.name, attachment.mimeType);
  const size = formatBytes(attachment.sizeBytes);
  const ext = extensionOf(attachment.name).toUpperCase();
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cn("group flex w-72 max-w-full items-center gap-3 rounded-xl border border-border bg-card p-2.5 pr-3.5 text-left shadow-xs transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60", className)}
        disabled={source === ""}
        aria-label={`Open ${attachment.name}`}
      >
        <FileTile kind={kind} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium text-foreground" title={attachment.name}>
            {attachment.name}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {[ext && ext !== kindLabel[kind].toUpperCase() ? `${kindLabel[kind]} · ${ext}` : kindLabel[kind], size]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
      </button>
      {open && <FilePreviewDialog attachment={attachment} source={source} onClose={() => setOpen(false)} />}
    </>
  );
}

type Loaded = { bytes: ArrayBuffer; text: string | null };

/** Fetches the file with this window's session; an external browser has no access to it. */
function useFileBytes(url: string | null, kind: FileKind) {
  const [state, setState] = useState<{ url: string; data?: Loaded; error?: string } | null>(null);
  useEffect(() => {
    if (!url || !previewable.has(kind) || kind === "image" || kind === "video" || kind === "audio") return;
    const controller = new AbortController();
    void fetch(url, { credentials: "same-origin", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("The file couldn’t be loaded.");
        const bytes = await response.arrayBuffer();
        const text =
          kind === "pdf"
            ? null
            : new TextDecoder().decode(bytes.byteLength > MAX_TEXT ? bytes.slice(0, MAX_TEXT) : bytes);
        setState({ url, data: { bytes, text } });
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted)
          setState({ url, error: failure instanceof Error ? failure.message : "The file couldn’t be loaded." });
      });
    return () => controller.abort();
  }, [url, kind]);
  return state?.url === url ? state : null;
}

type PreviewProps = { attachment: FileAttachment; onClose: () => void };
export function FilePreviewDialog({ source, ...props }: PreviewProps & { source?: string }) {
  return source === undefined ? <SignedFilePreview {...props} /> : <StoredFilePreview {...props} source={source} />;
}

function StoredFilePreview({ source, ...props }: PreviewProps & { source: string }) {
  const resource = useResource(source);
  return <PreviewWindow {...props} url={resource.url ?? null} downloadUrl={resource.url} urlError={resource.error} />;
}

function SignedFilePreview({ attachment, onClose }: PreviewProps) {
  const inline = useChatAsset({
    _tag: "attachment",
    attachmentId: attachment.id,
    fileName: attachment.name,
    mimeType: attachment.mimeType,
    disposition: "inline",
  });
  const download = useChatAsset({
    _tag: "attachment",
    attachmentId: attachment.id,
    fileName: attachment.name,
    mimeType: attachment.mimeType,
    disposition: "attachment",
  });
  return <PreviewWindow attachment={attachment} onClose={onClose} url={inline.url} downloadUrl={download.url} urlError={inline.error} downloadError={download.error} />;
}

function OpenPdf({ bytes }: { bytes: ArrayBuffer }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const header = new TextDecoder().decode(bytes.slice(0, 1024));
    if (!header.includes("%PDF-")) return;
    const href = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    setUrl(href);
    return () => URL.revokeObjectURL(href);
  }, [bytes]);
  return url ? <Button asChild size="sm" variant="ghost"><a href={url} target="_blank" rel="noopener noreferrer">Open in browser</a></Button> : null;
}

function PreviewWindow({ attachment, onClose, url, downloadUrl, urlError, downloadError }: PreviewProps & {
  url: string | null; downloadUrl?: string | null; urlError?: string; downloadError?: string;
}) {
  const kind = fileKind(attachment.name, attachment.mimeType);
  const loaded = useFileBytes(url, kind);
  const size = formatBytes(attachment.sizeBytes ?? loaded?.data?.bytes.byteLength);
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        showCloseButton
        className="flex h-[min(88vh,60rem)] w-[min(96vw,64rem)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
      >
        <div className="flex shrink-0 items-center gap-3 border-b border-border py-3 pr-12 pl-4">
          <FileTile kind={kind} className="size-9" />
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-sm font-medium">{attachment.name}</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              {[kindLabel[kind], size].filter(Boolean).join(" · ")}
            </DialogDescription>
          </div>
          <FileDownload url={downloadUrl} name={attachment.name} />
        </div>
        {kind === "pdf" && loaded?.data && <div className="flex shrink-0 justify-end border-b border-border px-3 py-1"><OpenPdf bytes={loaded.data.bytes} /></div>}
        {downloadError && <p role="alert" className="px-4 text-xs text-destructive">Download unavailable</p>}
        <div className="min-h-0 flex-1 bg-background">
          <PreviewBody attachment={attachment} kind={kind} url={url} urlError={urlError} loaded={loaded} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PreviewBody({
  attachment,
  kind,
  url,
  urlError,
  loaded,
}: {
  attachment: FileAttachment;
  kind: FileKind;
  url: string | null;
  urlError?: string;
  loaded: ReturnType<typeof useFileBytes>;
}) {
  if (urlError) return <SurfaceState kind="error" message={urlError} />;
  if (!previewable.has(kind))
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <FileTile kind={kind} className="size-16 [&_svg]:size-8" />
        <p className="text-sm font-medium">{kindLabel[kind]} files open in their own app</p>
        <p className="max-w-sm text-xs text-muted-foreground">Download it to open it on this computer.</p>
      </div>
    );
  if (!url) return <SurfaceState kind="loading" label="Opening…" />;
  if (kind === "image")
    return (
      <div className="flex h-full items-center justify-center overflow-auto bg-[conic-gradient(var(--muted)_25%,transparent_0_50%,var(--muted)_0_75%,transparent_0)] bg-[length:20px_20px] p-4">
        <img src={url} alt={attachment.name} className="max-h-full max-w-full rounded-md object-contain shadow-sm" />
      </div>
    );
  if (kind === "video")
    return (
      <div className="flex h-full items-center justify-center bg-black p-2">
        <video src={url} controls playsInline className="max-h-full max-w-full" />
      </div>
    );
  if (kind === "audio")
    return (
      <div className="flex h-full flex-col items-center justify-center gap-5 p-8">
        <FileTile kind="audio" className="size-20 rounded-2xl [&_svg]:size-10" />
        <audio src={url} controls className="w-full max-w-md" />
      </div>
    );
  if (loaded?.error) return <SurfaceState kind="error" message={loaded.error} />;
  if (!loaded?.data) return <SurfaceState kind="loading" label="Opening…" />;
  const { bytes, text } = loaded.data;
  if (kind === "pdf")
    return (
      <Suspense fallback={<SurfaceState kind="loading" label="Opening PDF…" />}>
        <PdfPreview bytes={bytes} name={attachment.name} />
      </Suspense>
    );
  const truncated = bytes.byteLength > MAX_TEXT;
  const body = text ?? "";
  if (kind === "csv") return <TablePreview text={body} tab={extensionOf(attachment.name) === "tsv" || body.split("\n", 1)[0]!.includes("\t")} />;
  if (kind === "markdown") return <Rendered source={body} name={attachment.name} truncated={truncated} render={(value) => <Markdown text={value} className="text-ui" />} />;
  if (kind === "html")
    return (
      <Rendered
        source={body}
        name={attachment.name}
        truncated={truncated}
        render={(value) => (
          // No scripts, forms or access to Tot: the page is shown, never run.
          <iframe title={attachment.name} sandbox="" srcDoc={value} className="h-full w-full rounded-md border border-border bg-white" />
        )}
        fill
      />
    );
  const shown = kind === "json" ? prettyJson(body) : body;
  return (
    <div className="flex h-full min-h-0 flex-col">
      {truncated && <TruncatedNote />}
      <SourceView text={shown} path={attachment.name} label={attachment.name} />
    </div>
  );
}

function prettyJson(text: string) {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function TruncatedNote() {
  return <p className="shrink-0 border-b border-border px-4 py-1.5 text-xs text-muted-foreground">Showing the first 2 MB. Download the file for the rest.</p>;
}

function Rendered({
  source,
  name,
  truncated,
  render,
  fill = false,
}: {
  source: string;
  name: string;
  truncated: boolean;
  render: (value: string) => React.ReactNode;
  fill?: boolean;
}) {
  const [mode, setMode] = useState<"preview" | "source">("preview");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-1.5">
        {(["preview", "source"] as const).map((value) => (
          <Button key={value} size="xs" variant={mode === value ? "secondary" : "ghost"} onClick={() => setMode(value)}>
            {value === "preview" ? "Preview" : "Source"}
          </Button>
        ))}
        {truncated && <span className="ml-auto text-xs text-muted-foreground">First 2 MB shown</span>}
      </div>
      {mode === "source" ? (
        <SourceView text={source} path={name} label={name} />
      ) : (
        <div className={cn("min-h-0 flex-1", fill ? "p-3" : "overflow-auto px-6 py-5")}>
          <div className={cn(fill ? "h-full" : "mx-auto max-w-3xl")}>{render(source)}</div>
        </div>
      )}
    </div>
  );
}

function TablePreview({ text, tab }: { text: string; tab: boolean }) {
  const { rows, truncated } = useMemo(() => parseDelimited(text, tab ? "\t" : ",", 1000), [text, tab]);
  if (!rows.length) return <SurfaceState kind="empty" title="This table is empty" />;
  const [head, ...body] = rows;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="min-w-full border-separate border-spacing-0 text-xs">
          <thead className="sticky top-0 z-10 bg-muted">
            <tr>
              <th className="w-10 border-b border-border px-2 py-1.5 text-right font-normal text-muted-foreground">#</th>
              {head!.map((cell, index) => (
                <th key={index} className="border-b border-l border-border px-3 py-1.5 text-left font-semibold whitespace-nowrap">
                  {cell}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((row, rowIndex) => (
              <tr key={rowIndex} className="odd:bg-muted/25 hover:bg-muted/50">
                <td className="border-b border-border px-2 py-1 text-right text-muted-foreground tabular-nums">{rowIndex + 1}</td>
                {head!.map((_, index) => (
                  <td key={index} className="max-w-[24rem] truncate border-b border-l border-border px-3 py-1" title={row[index]}>
                    {row[index] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="shrink-0 border-t border-border px-4 py-1.5 text-xs text-muted-foreground">
        {body.length.toLocaleString()} rows{truncated ? " shown. Download the file for the rest." : ""}
      </p>
    </div>
  );
}
