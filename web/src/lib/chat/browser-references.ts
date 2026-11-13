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
