import { useMemo, useRef } from "react";
import { XlsxEditor, defineXlsxPlugin } from "@betteroffice/xlsx-react";
import type { ViewerProps } from "./editor";

function cell(row: number, col: number) {
  let name = "";
  for (let i = col + 1; i > 0; i = Math.floor((i - 1) / 26))
    name = String.fromCharCode(65 + ((i - 1) % 26)) + name;
  return name + (row + 1);
}
export default function Sheets({ file, position, ready, onError }: ViewerProps) {
  const anchor = useRef("");
  const restore = useRef({ ...position });
  const plugins = useMemo(
    () => [
      defineXlsxPlugin({
        id: "tot-selection",
        createState: () => null,
        onEvent({ snapshot, navigation }) {
          const { sheet, cells } = restore.current;
          if (sheet && cells && snapshot.version) {
            restore.current = {};
            void navigation.selectCells(
              { sheetId: sheet, selection: cells },
              { expectVersion: snapshot.version },
            );
          }
          const s = snapshot.selection;
          if (!s) return;
          const prefix = "Sheet " + (s.sheetIndex + 1) + " (" + s.sheetId + ") ";
          position.sheet = s.sheetId;
          position.cells = s.cells ?? undefined;
          if (s.cells) {
            const { anchor: a, focus: b } = s.cells;
            const start = cell(Math.min(a.row, b.row), Math.min(a.col, b.col));
            const end = cell(Math.max(a.row, b.row), Math.max(a.col, b.col));
            anchor.current = prefix + start + (start === end ? "" : ":" + end);
          } else anchor.current = s.chartId ? prefix + "chart " + s.chartId : "";
        },
      }),
    ],
    [position],
  );
  return (
    <XlsxEditor
      file={file}
      readOnly
      showToolbar={false}
      plugins={plugins}
      onError={onError}
      onReady={() => {
        ready(async () => (anchor.current ? { anchor: anchor.current } : null));
      }}
    />
  );
}
