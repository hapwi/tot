// Presentation adapted from T3 Code's composer preview-annotation context (MIT),
// apps/web/src/components/composerContextPresentation.tsx.
// Copyright (c) 2026 T3 Tools Inc. See ../../lib/chat/LICENSE.t3.
import { MousePointerClickIcon, RotateCwIcon, XIcon } from "@/components/icons";
import { isRecord } from "../../../../src/shared/json.ts";
import type { DraftPhoto } from "@/components/composer-attachments";
import { ImageView } from "@/components/chat-media";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

/** One browser annotation and the screenshot attachments that belong only to it. */
export type BrowserReference = {
  record: Record<string, unknown>;
  annotationId: string | null;
  screenshots: DraftPhoto[];
};

const text = (value: unknown) => (typeof value === "string" ? value : "");
const count = (value: unknown) => (typeof value === "number" && value > 0 ? value : 0);
const plural = (value: number, noun: string) => `${value} ${noun}${value === 1 ? "" : "s"}`;
const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

export const isBrowserReference = (record: unknown): record is Record<string, unknown> =>
  isRecord(record) && record.kind === "preview-annotation";

/** The annotation a screenshot was captured for, from the exact name the composer gives it. */
export function screenshotAnnotationId(name: string) {
  return /^annotation-(.+)\.(?:png|webp|jpe?g)$/i.exec(name)?.[1] ?? null;
}

/**
 * Pairs each annotation record with its screenshots by exact annotation ID. An ID shared by more
 * than one record is ambiguous, so its screenshots stay ordinary attachments.
 */
export function browserReferences(records: unknown[], photos: DraftPhoto[]) {
  const annotations = records.filter(isBrowserReference);
  const ids = annotations.map((record) => text(record.annotationId) || null);
  const unique = (id: string | null) => id && ids.indexOf(id) === ids.lastIndexOf(id);
  const references: BrowserReference[] = annotations.map((record, index) => {
    const annotationId = ids[index];
    return {
      record,
      annotationId,
      screenshots: unique(annotationId)
        ? photos.filter((photo) => screenshotAnnotationId(photo.name) === annotationId)
        : [],
    };
  });
  const linked = new Set(references.flatMap((item) => item.screenshots.map((photo) => photo.id)));
  return { references, linked };
}

function elementName(element: Record<string, unknown>) {
  const tag = text(element.tagName).toLowerCase();
  const name = text(element.componentName) || (tag ? `<${tag}>` : "Element");
  const content = text(element.htmlPreview)
    .replace(/<[^>]*(?:>|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return content ? `${name} “${clip(content, 40)}”` : name;
}

function targetLabel(record: Record<string, unknown>) {
  const elements = Array.isArray(record.elements) ? record.elements.filter(isRecord) : [];
  const regions = count(record.regionCount);
  const strokes = count(record.strokeCount);
  const total = elements.length + regions + strokes;
  const first = elements.length
    ? elementName(elements[0])
    : regions
      ? "Marked region"
      : strokes
        ? "Drawing"
        : "Page snapshot";
  return total > 1 ? `${first} +${total - 1}` : first;
}

function pageName(record: Record<string, unknown>) {
  const title = text(record.pageTitle).trim();
  if (title) return title;
  try {
    const url = new URL(text(record.pageUrl));
    return `${url.host}${url.pathname === "/" ? "" : url.pathname}`;
  } catch {
    return text(record.pageUrl) || "Browser page";
  }
}

function describe(record: Record<string, unknown>) {
  const comment = text(record.comment).trim().replace(/\s+/g, " ");
  const target = targetLabel(record);
  const page = pageName(record);
  const styles = Array.isArray(record.styleChanges) ? record.styleChanges.length : 0;
  return {
    title: comment ? clip(comment, 80) : target,
    detail: [comment ? target : null, page, styles ? plural(styles, "style change") : null]
      .filter(Boolean)
      .join(" · "),
    tooltip: [
      page,
      text(record.pageUrl),
      text(record.targetSummary),
      comment,
      styles ? plural(styles, "style change") : "",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

export function BrowserReferences({
  references,
  sending,
  onRemove,
  onRetry,
}: {
  references: BrowserReference[];
  sending: boolean;
  onRemove: (reference: BrowserReference) => void;
  onRetry: (id: string) => void;
}) {
  if (!references.length) return null;
  return (
    <ul
      aria-label="Browser references"
      className="m-0 flex max-h-32 w-full min-w-0 list-none flex-wrap gap-2 overflow-y-auto overscroll-contain px-3 pt-2.5 pb-0"
    >
      {references.map((reference, index) => (
        <li key={reference.annotationId ?? index} className="contents">
          <BrowserReferenceCard
            reference={reference}
            sending={sending}
            onRemove={() => onRemove(reference)}
            onRetry={onRetry}
          />
        </li>
      ))}
    </ul>
  );
}

function BrowserReferenceCard({
  reference,
  sending,
  onRemove,
  onRetry,
}: {
  reference: BrowserReference;
  sending: boolean;
  onRemove: () => void;
  onRetry: (id: string) => void;
}) {
  const { title, detail, tooltip } = describe(reference.record);
  const screenshot = reference.screenshots[0];
  const failed = reference.screenshots.find((photo) => photo.error);
  const uploading = reference.screenshots.find((photo) => photo.uploading);
  return (
    <div
      data-slot="composer-browser-reference"
      title={tooltip}
      className={cn(
        "flex h-12 w-72 max-w-full shrink-0 items-center gap-2 overflow-hidden rounded-xl border border-border/80 bg-muted/40 pr-1 pl-1",
        failed && "border-destructive/50 bg-destructive/5",
      )}
    >
      <span className="relative size-10 shrink-0 overflow-hidden rounded-lg bg-background ring-1 ring-border/70">
        {screenshot ? (
          <ImageView
            url={screenshot.url}
            alt={`Screenshot of ${title}`}
            className="block size-full cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            imageClassName={cn(
              "size-full object-cover object-top",
              (uploading || failed) && "opacity-60",
            )}
          />
        ) : (
          <span className="flex size-full items-center justify-center text-muted-foreground">
            <MousePointerClickIcon aria-hidden className="size-4" />
          </span>
        )}
        {uploading && (
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <Spinner className="size-4" />
          </span>
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
        <span className="truncate text-[0.8125rem] font-medium text-foreground">{title}</span>
        <span
          role={failed ? "alert" : uploading ? "status" : undefined}
          className={cn("truncate text-xs text-muted-foreground", failed && "text-destructive")}
        >
          {failed?.error ?? uploading?.phase ?? detail}
        </span>
      </span>
      {failed && (
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="shrink-0 rounded-full text-destructive"
          aria-label={`Retry screenshot for ${title}`}
          onClick={() => onRetry(failed.id)}
        >
          <RotateCwIcon />
        </Button>
      )}
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        className="shrink-0 rounded-full text-muted-foreground"
        disabled={sending}
        aria-label={`Remove browser reference: ${title}`}
        onClick={onRemove}
      >
        <XIcon />
      </Button>
    </div>
  );
}
