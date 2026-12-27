// Adapted from T3 Code (MIT), revision 16918b57d6754d6f145e9b6367c825aa31a740da.
// Copyright (c) 2026 T3 Tools Inc. See LICENSE.t3.
/** Read only the published html_render envelope, never arbitrary assistant text. */
export function publishedHtmlReference(value: unknown, depth = 0): HtmlRenderReference | undefined {
  if (depth > 6) return;
  if (typeof value === "string") {
    if (value.length > 16_384) return;
    try {
      return publishedHtmlReference(JSON.parse(value), depth + 1);
    } catch {
      return;
    }
  }
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const block of value.slice(0, 100)) {
      if (block?.type !== "text") continue;
      const reference = publishedHtmlReference(block.text, depth + 1);
      if (reference) return reference;
    }
    return;
  }
  const data = value as Record<string, unknown>;
  if (data.isError === true || data.is_error === true || data.error != null) return;
  const direct = readHtmlRenderReference(data.htmlRender);
  if (direct) return direct;
  const structured = publishedHtmlReference(data.structuredContent, depth + 1);
  if (structured) return structured;
  if (Array.isArray(data.content)) return publishedHtmlReference(data.content, depth + 1);
}
export const HTML_RENDER_MIN_HEIGHT = 80;
export const HTML_RENDER_MAX_HEIGHT = 2000;
export const HTML_RENDER_MAX_TITLE_LENGTH = 200;

export interface HtmlRenderReference {
  readonly attachmentId: string;
  readonly title: string;
  readonly height: number;
  readonly heights?: ReadonlyArray<readonly [width: number, height: number]>;
  readonly outline?: string;
}

export const HTML_RENDER_MEASURE_WIDTHS = [320, 375, 430, 520, 640, 728, 860, 1000, 1144] as const;

export const HTML_RENDER_COLUMN_WIDTH = 728;

const MAX_MEASURED_HEIGHTS = 24;
const OUTLINE_BOX = "[tmg]\\d{1,4},\\d{1,4},[1-9]\\d{0,3},[1-9]\\d{0,3},[1-9]\\d{0,2}";
const OUTLINE_PATTERN = new RegExp(`^${OUTLINE_BOX}(?:;${OUTLINE_BOX}){0,47}$`);

function readMeasuredHeights(value: unknown) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MEASURED_HEIGHTS) {
    return undefined;
  }
  const heights = value.flatMap((entry) =>
    Array.isArray(entry) &&
    entry.length === 2 &&
    Number.isInteger(entry[0]) &&
    entry[0] >= 1 &&
    entry[0] <= 10_000 &&
    typeof entry[1] === "number" &&
    Number.isFinite(entry[1])
      ? [[entry[0] as number, clampHtmlRenderHeight(entry[1])] as const]
      : [],
  );
  return heights.length === value.length
    ? [...heights].sort((left, right) => left[0] - right[0])
    : undefined;
}

export function readHtmlRenderReference(value: unknown): HtmlRenderReference | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { attachmentId, title, height, heights, outline } = value as Record<string, unknown>;
  if (
    typeof attachmentId !== "string" ||
    attachmentId.length === 0 ||
    attachmentId.length > 256 ||
    typeof title !== "string" ||
    typeof height !== "number" ||
    !Number.isFinite(height)
  ) {
    return undefined;
  }
  const measured = readMeasuredHeights(heights);
  return {
    attachmentId,
    title: title.trim().slice(0, HTML_RENDER_MAX_TITLE_LENGTH) || "HTML",
    height: clampHtmlRenderHeight(height),
    ...(measured === undefined ? {} : { heights: measured }),
    ...(measured !== undefined && typeof outline === "string" && OUTLINE_PATTERN.test(outline)
      ? { outline }
      : {}),
  };
}

export function clampHtmlRenderHeight(height: number): number {
  return Math.min(HTML_RENDER_MAX_HEIGHT, Math.max(HTML_RENDER_MIN_HEIGHT, Math.round(height)));
}
