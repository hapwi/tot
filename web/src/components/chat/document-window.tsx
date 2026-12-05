import { useEffect, useState } from "react";
import { FileDownload } from "@/components/file-download";
import PdfPreview from "./pdf-preview";

type DocumentState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; name: string; bytes: ArrayBuffer; url: string };

export default function DocumentWindow({ token }: { token: string }) {
  const [state, setState] = useState<DocumentState>({ kind: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    void (async () => {
      const response = await fetch("/api/document-preview/open", {
        method: "POST",
        credentials: "omit",
        headers: { "content-type": "application/json", "x-tot-request": "1" },
        body: JSON.stringify({ token }),
        signal: controller.signal,
      });
      if (!response.ok || response.headers.get("content-type") !== "application/pdf")
        throw new Error("PDF preview unavailable.");
      const name = decodeURIComponent(
        response.headers.get("content-disposition")?.split("UTF-8''")[1] ?? "Document.pdf",
      );
      const bytes = await response.arrayBuffer();
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      document.title = `${name} · Tot`;
      setState({ kind: "ready", name, bytes, url });
    })().catch(() => {
      if (!controller.signal.aborted) setState({ kind: "error" });
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [token]);

  return (
    <main className="flex h-dvh min-h-0 flex-col bg-background text-foreground">
      <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-2">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-medium">
            {state.kind === "ready" ? state.name : "Document.pdf"}
          </h1>
          <p className="text-xs text-muted-foreground">PDF preview</p>
        </div>
        {state.kind === "ready" && <FileDownload name={state.name} url={state.url} />}
      </header>
      {state.kind === "ready" ? (
        <PdfPreview name={state.name} bytes={state.bytes} />
      ) : (
        <p
          role={state.kind === "error" ? "alert" : "status"}
          className="p-6 text-sm text-muted-foreground"
        >
          {state.kind === "error"
            ? "This preview is unavailable or has expired. Open the PDF again from chat."
            : "Opening PDF…"}
        </p>
      )}
    </main>
  );
}
