import { useState } from "react";

type SavePicker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;

/** A paired resource or unsent draft may only have bytes in this window. */
export function FileDownload({ url, name }: { url?: string | null; name: string }) {
  const [error, setError] = useState(false);
  const save = async () => {
    if (!url) return;
    setError(false);
    try {
      const browser = window as Window & { showSaveFilePicker?: SavePicker };
      if (url.startsWith("blob:") && browser.showSaveFilePicker) {
        const handle = await browser.showSaveFilePicker({ suggestedName: name });
        const response = await fetch(url);
        if (!response.ok || !response.body) throw new Error("File unavailable");
        await response.body.pipeTo(await handle.createWritable());
        return;
      }
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === "AbortError")) setError(true);
    }
  };
  return (
    <div>
      <button type="button" disabled={!url} onClick={() => void save()}>
        Download
      </button>
      {error && <p role="alert">Couldn’t save the file. Try again.</p>}
    </div>
  );
}
