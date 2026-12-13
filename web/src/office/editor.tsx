import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import "./office.css";

const native = location.search === "?rune";
type FileState = { bytes: ArrayBuffer; revision: string; path: string };
type Selection = { anchor: string; quote?: string };
type Cell = { row: number; col: number };
export type ViewerProps = {
  file: ArrayBuffer;
  position: {
    page?: number;
    slide?: number;
    sheet?: string;
    cells?: { anchor: Cell; focus: Cell };
  };
  ready: (read: () => Promise<Selection | null>) => void;
  onError: (error: Error) => void;
};
const Word = lazy(() => import("./word"));
const Slides = lazy(() => import("./slides"));
const Sheets = lazy(() => import("./sheets"));

export default function Office({ ticket }: { ticket: string }) {
  const [file, setFile] = useState<FileState>();
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState("");
  const [working, setWorking] = useState(false);
  const [updated, setUpdated] = useState(false);
  const session = useRef(ticket || history.state?.session || "");
  const revision = useRef("");
  const position = useRef<ViewerProps["position"]>({});
  const selection = useRef<Parameters<ViewerProps["ready"]>[0]>(null);
  const failure = useCallback((e: Error) => setError(e.message || "Couldn’t open this file."), []);
  const request = useCallback(async (action: string, body?: string) => {
    const response = await fetch("/api/office/" + action, {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      headers: {
        "x-tot-request": "1",
        "x-tot-office": session.current,
        "x-tot-revision": revision.current,
      },
      body,
    });
    if (!response.ok)
      throw new Error(
        (await response.json().catch(() => null))?.error || "Couldn’t reach Tot. Try again.",
      );
    return response;
  }, []);
  useEffect(() => {
    let stopped = false,
      busy = false;
    const refresh = async (initial = false) => {
      if (busy || (!initial && document.hidden)) return;
      busy = true;
      try {
        if (!initial) {
          const state = await (await request("version")).json();
          setWorking(state.working);
          if (state.missing) {
            setOffline("File removed or moved");
            return;
          }
          if (!state.changed) {
            setOffline("");
            return;
          }
        }
        const res = await request(initial && !history.state?.session ? "open" : "reload");
        session.current = res.headers.get("x-tot-office")!;
        history.replaceState({ session: session.current }, "");
        const bytes = await res.arrayBuffer();
        if (stopped) return;
        setOffline("");
        if (revision.current === res.headers.get("x-tot-revision")) return;
        revision.current = res.headers.get("x-tot-revision")!;
        const path = decodeURIComponent(res.headers.get("x-tot-path")!);
        document.title = path.split("/").pop()!;
        setReady(false);
        setUpdated(!initial);
        setError("");
        setFile({ bytes, path, revision: revision.current });
      } catch (e) {
        setOffline((e as Error).message);
      } finally {
        busy = false;
      }
    };
    void refresh(true);
    const check = () => void refresh(!revision.current);
    const interval = setInterval(check, 1000);
    document.addEventListener("visibilitychange", check);
    return () => {
      stopped = true;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", check);
    };
  }, [request]);
  useEffect(() => {
    if (!ready || !updated) return;
    const timer = setTimeout(() => setUpdated(false), 2400);
    return () => clearTimeout(timer);
  }, [ready, updated]);
  const onReady = useCallback<ViewerProps["ready"]>((read) => {
    selection.current = read;
    setReady(true);
  }, []);
  const ask = useCallback(async () => {
    setError("");
    const current = revision.current;
    const selected = await selection.current?.();
    if (!selected) throw new Error("Select text, cells or a slide to reference in your message.");
    if (current !== revision.current) throw new Error("Select the updated content again.");
    const { id, text } = await (
      await request("select", JSON.stringify({ quote: "", ...selected }))
    ).json();
    // Only an opaque single-use key crosses the Work area address bar.
    if (!native && !location.search.includes("in-app")) {
      await navigator.clipboard.writeText(text);
      return;
    }
    history.replaceState(history.state, "", "#ask-" + id);
  }, [request]);
  const status = offline
    ? "Offline"
    : !ready
      ? "Opening…"
      : working
        ? "Tot is editing"
        : updated
          ? "Just updated"
          : "View only";
  useEffect(() => {
    if (!native) return;
    document.title = (file?.path.split("/").pop() ?? "Document") + " · " + status;
    const select = () => {
      if (ready && !offline) void ask().catch(failure);
    };
    window.addEventListener("tot-office-selection", select);
    return () => window.removeEventListener("tot-office-selection", select);
  }, [file, status, ask, failure, ready, offline]);
  const Viewer = file?.path.match(/\.xlsx$/i)
    ? Sheets
    : file?.path.match(/\.pptx$/i)
      ? Slides
      : Word;
  return (
    <main className="office" data-active={working || updated}>
      {!native && (
        <header>
          <strong title={file?.path}>{file?.path.split("/").pop() ?? "Opening document…"}</strong>
          <span role="status">{status}</span>
          <button
            className="primary"
            disabled={!ready || !!offline}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void ask().catch(failure)}
          >
            {location.search.includes("in-app")
              ? "Ask Tot about selection"
              : "Copy selection for Tot"}
          </button>
        </header>
      )}
      {(error || offline) && <div role="alert">{offline || error}</div>}
      {file && (
        <section>
          <Suspense fallback={<p>Loading document…</p>}>
            <Viewer
              key={file.revision}
              file={file.bytes}
              ready={onReady}
              position={position.current}
              onError={failure}
            />
          </Suspense>
        </section>
      )}
    </main>
  );
}
