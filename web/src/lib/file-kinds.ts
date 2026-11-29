/** How Tot shows a file: its icon, colour, label and which in-app preview can open it. */
export type FileKind =
  | "pdf"
  | "image"
  | "video"
  | "audio"
  | "markdown"
  | "csv"
  | "json"
  | "html"
  | "code"
  | "text"
  | "sheet"
  | "doc"
  | "slides"
  | "archive"
  | "other";

const code = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cc",
  "cpp", "hpp", "cs", "php", "sh", "bash", "zsh", "sql", "css", "scss", "yaml", "yml", "toml", "xml",
  "ini", "env", "dockerfile", "gradle", "lua", "r", "dart", "vue", "svelte", "graphql",
]);
const text = new Set(["txt", "log", "diff", "patch", "rtf", "ics", "vtt", "srt"]);

export function extensionOf(name: string) {
  const base = name.toLowerCase().split("/").at(-1) ?? "";
  if (base === "dockerfile" || base === "makefile") return base;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1) : "";
}

export function fileKind(name: string, mimeType = ""): FileKind {
  const ext = extensionOf(name);
  const mime = mimeType.toLowerCase();
  if (ext === "pdf" || mime === "application/pdf") return "pdf";
  if (mime.startsWith("image/") && ext !== "svg") return "image";
  if (mime.startsWith("video/") || ["mp4", "mov", "webm", "m4v"].includes(ext)) return "video";
  if (mime.startsWith("audio/") || ["mp3", "wav", "m4a", "ogg", "flac", "aac"].includes(ext)) return "audio";
  if (ext === "md" || ext === "markdown" || mime === "text/markdown") return "markdown";
  if (ext === "csv" || ext === "tsv" || mime === "text/csv" || mime === "text/tab-separated-values") return "csv";
  if (ext === "json" || ext === "jsonl" || mime === "application/json") return "json";
  if (ext === "html" || ext === "htm" || ext === "svg" || mime === "text/html") return "html";
  if (["xls", "xlsx", "numbers", "ods"].includes(ext)) return "sheet";
  if (["doc", "docx", "pages", "odt"].includes(ext)) return "doc";
  if (["ppt", "pptx", "key", "odp"].includes(ext)) return "slides";
  if (["zip", "tar", "gz", "tgz", "7z", "rar", "bz2", "xz"].includes(ext)) return "archive";
  if (code.has(ext)) return "code";
  if (text.has(ext) || mime.startsWith("text/")) return "text";
  return "other";
}

export const kindLabel: Record<FileKind, string> = {
  pdf: "PDF",
  image: "Image",
  video: "Video",
  audio: "Audio",
  markdown: "Markdown",
  csv: "Table",
  json: "JSON",
  html: "Web page",
  code: "Code",
  text: "Text",
  sheet: "Spreadsheet",
  doc: "Document",
  slides: "Presentation",
  archive: "Archive",
  other: "File",
};

/** Tailwind classes for the file tile: a tinted square with a matching icon colour. */
export const kindTone: Record<FileKind, string> = {
  pdf: "bg-red-500/12 text-red-600 dark:text-red-400",
  image: "bg-sky-500/12 text-sky-600 dark:text-sky-400",
  video: "bg-violet-500/12 text-violet-600 dark:text-violet-400",
  audio: "bg-pink-500/12 text-pink-600 dark:text-pink-400",
  markdown: "bg-slate-500/12 text-slate-600 dark:text-slate-300",
  csv: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
  json: "bg-amber-500/12 text-amber-600 dark:text-amber-400",
  html: "bg-orange-500/12 text-orange-600 dark:text-orange-400",
  code: "bg-indigo-500/12 text-indigo-600 dark:text-indigo-400",
  text: "bg-zinc-500/12 text-zinc-600 dark:text-zinc-300",
  sheet: "bg-green-600/12 text-green-700 dark:text-green-400",
  doc: "bg-blue-600/12 text-blue-700 dark:text-blue-400",
  slides: "bg-orange-600/12 text-orange-700 dark:text-orange-400",
  archive: "bg-yellow-600/12 text-yellow-700 dark:text-yellow-400",
  other: "bg-muted text-muted-foreground",
};

/** Kinds Tot can show inside the app. Office documents and archives offer a download instead. */
export const previewable = new Set<FileKind>(["pdf", "image", "video", "audio", "markdown", "csv", "json", "html", "code", "text"]);

export function formatBytes(bytes: number | null | undefined) {
  if (!bytes || bytes < 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** A small, quote-aware CSV/TSV reader for previews. Stops after `limit` rows. */
export function parseDelimited(source: string, delimiter: string, limit = 1000) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < source.length; index++) {
    const char = source[index]!;
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          cell += '"';
          index++;
        } else quoted = false;
      } else cell += char;
      continue;
    }
    if (char === '"' && cell === "") quoted = true;
    else if (char === delimiter) {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") index++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      if (rows.length >= limit) return { rows, truncated: index < source.length - 1 };
    } else cell += char;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return { rows, truncated: false };
}
