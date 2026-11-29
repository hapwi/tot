import { useEffect, useState, type ComponentProps } from "react";
import { apiFetch, currentMachine } from "@/lib/machines";

const artifactPolicy =
  "default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src data: https:; font-src data: https:; connect-src 'none'; form-action 'none'; base-uri 'none'";

export function useResource(source: string | undefined) {
  const authenticated = Boolean(currentMachine() && source?.startsWith("/api/"));
  const [resolved, setResolved] = useState<{ source: string; url?: string; error?: string } | null>(null);
  // eslint-disable-next-line react-doctor/no-set-state-after-await-in-effect -- the setter is gated by this effect's abort signal, which its cleanup aborts
  useEffect(() => {
    if (!authenticated || !source) return;
    const abort = new AbortController();
    let url: string | undefined;
    void (async () => {
      const response = await apiFetch(source, { signal: abort.signal });
      if (!response.ok) throw new Error("Resource unavailable.");
      const blob = source.startsWith("/api/artifact?")
        ? new Blob(
            [
              `<meta http-equiv="Content-Security-Policy" content="${artifactPolicy}">`,
              await response.text(),
            ],
            { type: "text/html" },
          )
        : await response.blob();
      if (abort.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setResolved({ source, url });
    })().catch(() => {
      if (!abort.signal.aborted) setResolved({ source, error: "The attachment could not be loaded." });
    });
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [source, authenticated]);
  return authenticated
    ? resolved && resolved.source === source
      ? resolved
      : { url: undefined, error: undefined }
    : { url: source, error: undefined };
}

export function useResourceUrl(source: string | undefined) {
  return useResource(source).url;
}

export function ResourceImage({ src, ...props }: ComponentProps<"img">) {
  const url = useResourceUrl(typeof src === "string" ? src : undefined);
  return <img {...props} src={url} />;
}

export function ResourceLink({ href, ...props }: ComponentProps<"a">) {
  const url = useResourceUrl(href);
  return <a {...props} href={url} aria-disabled={!url} />;
}
