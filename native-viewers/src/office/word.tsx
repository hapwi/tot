import { useRef } from "react";
import { DocxEditor, type DocxEditorRef } from "@betteroffice/docx-react";
import { configureDefaultFonts } from "@betteroffice/docx/layout";
import "@betteroffice/docx-react/styles.css";
import type { ViewerProps } from "./editor";

configureDefaultFonts({ load: () => import("@betteroffice/fonts") });
export default function Word({ file, position, ready, onError }: ViewerProps) {
  const apiRef = useRef<DocxEditorRef | null>(null);
  return (
    <div
      style={{ height: "100%" }}
      onScrollCapture={() => {
        if (apiRef.current) position.page = apiRef.current.getCurrentPage();
      }}
    >
      <DocxEditor
        file={file}
        onError={onError}
        readOnly
        mode="viewing"
        showToolbar={false}
        onReady={(api) => {
          apiRef.current = api;
          if (position.page) api.scrollToPage(position.page);
          ready(async () => {
            const info = await api.readSelectionInfo();
            const quote = info?.selectedText || window.getSelection()?.toString();
            return quote
              ? {
                  anchor:
                    "Page " +
                    api.getCurrentPage() +
                    (info?.paraId ? ", paragraph " + info.paraId : ""),
                  quote,
                }
              : null;
          });
        }}
      />
    </div>
  );
}
