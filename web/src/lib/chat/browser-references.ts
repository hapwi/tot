import { isRecord } from "../../../../src/shared/json.ts";
import type { DraftPhoto } from "@/components/composer-attachments";
/** One browser annotation and the screenshot attachments that belong only to it. */
export type BrowserReference = {
  record: Record<string, unknown>;
  annotationId: string | null;
  screenshots: DraftPhoto[];
};

const text = (value: unknown) => (typeof value === "string" ? value : "");
export const isBrowserReference = (record: unknown): record is Record<string, unknown> =>
  isRecord(record) && record.kind === "preview-annotation";

const annotationLink =
  /\[([^\]\n]{0,512})\]\(t3-context:\/\/v1\/preview-annotation\/([a-z0-9_-]{1,128})\)/gi;

function annotationRecords(records: readonly unknown[]) {
  return records
    .filter(isBrowserReference)
    .filter(
      (record): record is Record<string, unknown> & { contextId: string } =>
        typeof record.contextId === "string" && /^[a-z0-9_-]{1,128}$/i.test(record.contextId),
    );
}

/** The backend expands linked annotation records into the comment and selected page targets. */
export function withAnnotationLinks(draft: string, records: readonly unknown[]) {
  const linked = new Set(Array.from(draft.matchAll(annotationLink), (match) => match[2]));
  const links: string[] = [];
  for (const record of annotationRecords(records)) {
    if (linked.has(record.contextId)) continue;
    linked.add(record.contextId);
    const label = text(record.label)
      .replace(/[[\]\\\r\n]/g, " ")
      .trim()
      .slice(0, 200);
    links.push(
      `[${label || "Browser annotation"}](t3-context://v1/preview-annotation/${record.contextId})`,
    );
  }
  return links.length ? [draft.trimEnd(), ...links].filter(Boolean).join("\n\n") : draft;
}

export function annotationMessageText(body: string, context: unknown) {
  if (!isRecord(context) || !Array.isArray(context.records)) return body;
  const annotations = annotationRecords(context.records);
  if (!annotations.length) return body;
  const comments = new Map(
    annotations.map((record) => [record.contextId, text(record.comment).trim()]),
  );
  const shown = new Set<string>();
  const message = body.replace(annotationLink, (source, label: string, id: string) => {
    if (!comments.has(id)) return source;
    shown.add(id);
    return comments.get(id) || label;
  });
  // Earlier sends stored the note beside the screenshot without linking it in the message.
  return [message, ...Array.from(comments, ([id, comment]) => (shown.has(id) ? "" : comment))]
    .filter(Boolean)
    .join("\n\n");
}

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
