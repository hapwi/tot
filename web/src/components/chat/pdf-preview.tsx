import { useEffect, useRef, useState } from "react";
import { getDocument, GlobalWorkerOptions, PDFWorker, type PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import fallbackUrl from "pdfjs-dist/wasm/openjpeg_nowasm_fallback.js?url";

import { MinusIcon, PlusIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";

// Adapted from T3's pdfDocument.ts: fonts, CMaps and decoders ship with the app, so a PDF
// renders the same offline and never fetches anything from the network.
GlobalWorkerOptions.workerSrc = workerUrl;
const standardFonts = import.meta.glob<string>("../../../../node_modules/pdfjs-dist/standard_fonts/*", {
  query: "?url",
  import: "default",
  eager: true,
});
const cMaps = import.meta.glob<string>("../../../../node_modules/pdfjs-dist/cmaps/*.bcmap", {
  query: "?url",
  import: "default",
  eager: true,
});
const wasm = import.meta.glob<string>("../../../../node_modules/pdfjs-dist/wasm/*.{wasm,js}", {
  query: "?url",
  import: "default",
  eager: true,
});
class BinaryDataFactory {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const [assets, directory] =
      kind === "cMapUrl" ? [cMaps, "cmaps"] : kind === "wasmUrl" ? [wasm, "wasm"] : [standardFonts, "standard_fonts"];
    const url = assets[`../../../../node_modules/pdfjs-dist/${directory}/${filename}`];
    if (!url) throw new Error(`Unsupported PDF ${directory} asset.`);
    // Small assets are inlined by the build; Tot's connect-src policy doesn't allow fetching data: URLs.
    if (url.startsWith("data:")) {
      const encoded = url.slice(url.indexOf(",") + 1);
      return Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
    }
    const response = await fetch(url);
    if (!response.ok) throw new Error(`PDF ${directory} asset unavailable.`);
    return new Uint8Array(await response.arrayBuffer());
  }
}
// One shared worker: starting pdf.js recompiles a large script, so documents reuse it.
let worker: PDFWorker | undefined;

const MAX_PAGES = 300;

/** Pages render one after another at the panel's width, sharp on high-density screens. */
export default function PdfPreview({ bytes, name }: { bytes: ArrayBuffer; name: string }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(0);
  const frame = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    worker ??= new PDFWorker();
    const task = getDocument({
      worker,
      data: new Uint8Array(bytes.slice(0)),
      useSystemFonts: true,
      useWorkerFetch: false,
      BinaryDataFactory,
      wasmUrl: new URL(".", new URL(fallbackUrl, window.location.href)).href,
      useWasm: true,
    });
    task.promise
      .then((document) => current && setPdf(document))
      .catch((failure: unknown) => {
        if (!current) return;
        const message = failure instanceof Error ? failure.message : "";
        setError(/password/i.test(message) ? "This PDF is password protected." : "This PDF couldn’t be opened.");
      });
    return () => {
      current = false;
      void task.destroy();
    };
  }, [bytes]);

  useEffect(() => {
    const node = frame.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const pageWidth = Math.max(1, Math.min(width - 24, 980) * zoom);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          {pdf ? `${pdf.numPages} ${pdf.numPages === 1 ? "page" : "pages"}` : error ? "" : "Opening…"}
        </span>
        <Button variant="ghost" size="icon-xs" aria-label="Zoom out" disabled={zoom <= 0.5} onClick={() => setZoom((value) => Math.max(0.5, value - 0.25))}>
          <MinusIcon />
        </Button>
        <button type="button" className="w-12 rounded px-1 tabular-nums hover:bg-muted" onClick={() => setZoom(1)} title="Fit width">
          {Math.round(zoom * 100)}%
        </button>
        <Button variant="ghost" size="icon-xs" aria-label="Zoom in" disabled={zoom >= 3} onClick={() => setZoom((value) => Math.min(3, value + 0.25))}>
          <PlusIcon />
        </Button>
      </div>
      <div ref={frame} className="min-h-0 flex-1 overflow-auto bg-muted/40" aria-label={name}>
        {error ? (
          <p className="p-6 text-center text-sm text-muted-foreground">{error}</p>
        ) : pdf && width > 0 ? (
          <div className="mx-auto flex w-max min-w-full flex-col items-center gap-3 px-3 py-4">
            {Array.from({ length: Math.min(pdf.numPages, MAX_PAGES) }, (_, index) => (
              <PdfPage key={index} pdf={pdf} index={index + 1} width={pageWidth} />
            ))}
            {pdf.numPages > MAX_PAGES && (
              <p className="text-xs text-muted-foreground">Showing the first {MAX_PAGES} pages. Download the file for the rest.</p>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function PdfPage({ pdf, index, width }: { pdf: PDFDocumentProxy; index: number; width: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(1.294);
  const [visible, setVisible] = useState(index <= 2);
  const [error, setError] = useState(false);

  // Render only pages near the viewport; long documents stay responsive.
  useEffect(() => {
    const node = holder.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        setVisible(Boolean(entry?.isIntersecting));
      },
      { rootMargin: "800px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    const node = canvas.current;
    if (!node) return;
    let cancelled = false;
    let render: { cancel: () => void; promise: Promise<void> } | undefined;
    void pdf.getPage(index).then((page) => {
      if (cancelled) return;
      const base = page.getViewport({ scale: 1 });
      setRatio(base.height / base.width);
      const scale = width / base.width;
      const density = Math.min(window.devicePixelRatio || 1, 3, 4096 / (width * Math.max(1, base.height / base.width)));
      const viewport = page.getViewport({ scale: scale * density });
      node.width = Math.floor(viewport.width);
      node.height = Math.floor(viewport.height);
      render = page.render({ canvas: node, viewport });
      return render.promise;
    }).catch(() => { if (!cancelled) setError(true); });
    return () => {
      cancelled = true;
      render?.cancel();
      node.width = 0;
      node.height = 0;
    };
  }, [pdf, index, width, visible]);

  return (
    <div
      ref={holder}
      className="overflow-hidden rounded-sm bg-white shadow-sm ring-1 ring-black/10"
      style={{ width, height: width * ratio }}
    >
      {error && <p role="status" className="p-4 text-sm text-black">Page {index} couldn’t be rendered.</p>}
      <canvas ref={canvas} aria-label={`Page ${index}`} className="block size-full" />
    </div>
  );
}
