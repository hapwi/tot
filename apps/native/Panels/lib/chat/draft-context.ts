// Adapted from T3 Code (MIT), revision 16918b57d6754d6f145e9b6367c825aa31a740da.
// Copyright (c) 2026 T3 Tools Inc. See LICENSE.t3.
import { isRecord } from "../../../../../src/shared/json.ts";
const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];
const text = (value: unknown) => (typeof value === "string" ? value : "");
function fnv1a64(value: string) {
  let forward = 0x811c9dc5,
    reverse = 0x9dc5811c;
  for (let index = 0; index < value.length; index++) {
    forward = Math.imul(forward ^ value.charCodeAt(index), 0x01000193) >>> 0;
    reverse = Math.imul(reverse ^ value.charCodeAt(value.length - 1 - index), 0x01000193) >>> 0;
  }
  return forward.toString(16).padStart(8, "0") + reverse.toString(16).padStart(8, "0");
}
export function contextId(kind: string, id: string) {
  const producer = `${kind}_${id}`;
  if (/^[a-z0-9_-]{1,128}$/i.test(producer)) return producer;
  const slug = producer
    .replace(/[^a-z0-9_-]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${slug || "ctx"}-${fnv1a64(producer)}`;
}
const label = (value: string, kind: string) =>
  value
    .replace(/[[\]\\\r\n]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200) || kind;
const clamp = (value: unknown, max: number) =>
  text(value).length <= max ? text(value) : text(value).slice(0, max - 16) + "\n… truncated …";

/** Preserve native context IDs referenced by saved prompt links. */
export function draftContextRecords(draft: Record<string, unknown>): unknown[] {
  const records: unknown[] = [
    ...(Array.isArray(draft.records) ? draft.records : []),
    ...list(draft.threadContexts),
  ];
  for (const item of list(draft.terminalContexts)) {
    if (!text(item.id)) continue;
    records.push({
      version: 1,
      contextId: contextId("terminal", text(item.id)),
      kind: "terminal",
      label: label(
        `${text(item.terminalLabel)} L${item.lineStart}${item.lineEnd === item.lineStart ? "" : `–L${item.lineEnd}`}`,
        "terminal",
      ),
      terminalId: item.terminalId,
      terminalLabel: item.terminalLabel,
      lineStart: item.lineStart,
      lineEnd: item.lineEnd,
      text: text(item.text)
        .replace(/\r\n/g, "\n")
        .replace(/^\n+|\n+$/g, ""),
    });
  }
  for (const item of list(draft.reviewComments)) {
    if (!text(item.id)) continue;
    records.push({
      version: 1,
      contextId: contextId("review-comment", text(item.id)),
      kind: "review-comment",
      label: label(
        `${text(item.filePath).split(/[\\/]/).at(-1)} ${text(item.rangeLabel)}`,
        "review-comment",
      ),
      sectionId: item.sectionId,
      sectionTitle: item.sectionTitle,
      filePath: item.filePath,
      startIndex: item.startIndex,
      endIndex: item.endIndex,
      rangeLabel: item.rangeLabel,
      text: clamp(item.text, 16000),
      diff: clamp(item.diff, 32000),
      ...(item.fenceLanguage !== undefined ? { fenceLanguage: item.fenceLanguage } : {}),
      ...(item.pullRequest !== undefined ? { pullRequest: item.pullRequest } : {}),
    });
  }
  for (const item of list(draft.previewAnnotations)) {
    if (!text(item.id)) continue;
    const elements = list(item.elements).filter((target) => isRecord(target.element));
    const regions = list(item.regions),
      strokes = list(item.strokes),
      changes = list(item.styleChanges);
    const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
    records.push({
      version: 1,
      contextId: contextId("preview-annotation", text(item.id)),
      kind: "preview-annotation",
      label: label(
        text(item.comment).trim() || text(item.pageTitle) || "Preview annotation",
        "preview-annotation",
      ),
      annotationId: item.id,
      pageUrl: item.pageUrl,
      pageTitle: item.pageTitle ?? null,
      comment: text(item.comment).trim(),
      targetSummary: [
        elements.length ? plural(elements.length, "selected element") : "",
        regions.length ? plural(regions.length, "marked region") : "",
        strokes.length ? plural(strokes.length, "drawing") : "",
      ]
        .filter(Boolean)
        .join(", "),
      styleChanges: changes.map(
        (change) => `${change.property}: ${change.previousValue || "(unset)"} → ${change.value}`,
      ),
      styleChangeDetails: changes,
      ...(elements.length
        ? {
            elements: elements.map((target) => target.element),
            elementIds: elements.map((target) => target.id),
          }
        : {}),
      ...(regions.length ? { regionCount: regions.length } : {}),
      ...(strokes.length ? { strokeCount: strokes.length } : {}),
      ...(list(draft.attachments).some((image) => image.id === item.id)
        ? { screenshotContextId: contextId("image", text(item.id)) }
        : {}),
    });
  }
  return records;
}
