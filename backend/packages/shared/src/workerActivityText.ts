export const WORKER_DETAIL_LIMIT = 8192;
export const WORKER_INPUT_LIMIT = 4096;

export function workerActivityText(value: string, limit = WORKER_DETAIL_LIMIT, tail = false) {
  const sourceLimit = 64 * 1024;
  const normalized = value.slice(0, sourceLimit)
    // oxlint-disable-next-line no-control-regex -- Explicitly filter control bytes.
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/gu, "")
    // oxlint-disable-next-line no-control-regex -- Explicitly filter control bytes.
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, "")
    // oxlint-disable-next-line no-control-regex -- Explicitly filter control bytes.
    .replace(/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, "")
    .replace(/\r\n?/gu, "\n");
  const redacted = normalized
    .replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*(?:-----END [^-\n]*PRIVATE KEY-----|$)/gu, "[redacted private key]")
    .replace(/\b(?:g[h]p_|gh[ousr]_|github_pat_|sk-(?:proj-)?|xox[baprs]-|ya29\.|AKIA|ASIA)[A-Za-z0-9_-]*/gu, "[redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/gu, "[redacted]")
    .replace(/\b(Bearer|Basic)[ \t]+[^\s,;'"]+/giu, "$1 [redacted]")
    .replace(/\b((?:Set-)?Cookie:[ \t]*)[^\r\n]+/giu, "$1[redacted]")
    .replace(/(\b[\w-]{0,64}(?:token|secret|password|passwd|api[_-]?key|authorization|credential)[\w-]{0,32}["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;]+)/giu, "$1[redacted]")
    .replace(/(^|[\s;|&])(--?(?:token|secret|password|passwd|api[-_]?key|auth[-_]?token|access[-_]?token|bearer|credential)[ \t]+)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s;|&]+)/giu, "$1$2[redacted]")
    .replace(/\bhttps?:\/\/[^\s<>"']+/giu, (source) => {
      try {
        const url = new URL(source);
        return url.username || url.password || url.search || url.hash ? url.origin + url.pathname : source;
      } catch {
        return "[redacted URL]";
      }
    });
  const truncated = redacted.length > limit || value.length > sourceLimit;
  let text = tail ? redacted.slice(-limit) : redacted.slice(0, limit);
  text = text.replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, "").trimEnd();
  return { text, truncated, redacted: redacted !== normalized };
}
