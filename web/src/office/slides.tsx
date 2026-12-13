import { useMemo, useRef } from "react";
import { PptxEditor, definePptxPlugin } from "@betteroffice/pptx-react";
import { resolveMetricCompatFace } from "@betteroffice/fonts";
import type { ViewerProps } from "./editor";

const fonts = ["Arial", "Calibri", "Times New Roman", "Courier New"].flatMap((family) =>
  [false, true].flatMap((bold) =>
    [false, true].flatMap((italic) => {
      const face = resolveMetricCompatFace(family, bold, italic);
      return face ? [{ face }] : [];
    }),
  ),
);
export default function Slides({ file, position, ready, onError }: ViewerProps) {
  const initial = useRef(position.slide ?? 1);
  const anchor = useRef("Slide " + initial.current);
  const plugins = useMemo(
    () => [
      definePptxPlugin({
        id: "tot-selection",
        createState: () => null,
        onEvent({ snapshot }) {
          const s = snapshot.selection;
          if (!s) return;
          position.slide = s.slide;
          const t = s.target;
          anchor.current =
            "Slide " +
            s.slide +
            " (" +
            s.slideId +
            ")" +
            (t.kind !== "slide" ? ", shape " + t.shapeId : "") +
            (t.kind === "text"
              ? ", story " +
                t.storyId +
                ", offsets " +
                Math.min(t.anchor, t.focus) +
                "–" +
                Math.max(t.anchor, t.focus)
              : "");
        },
      }),
    ],
    [position],
  );
  return (
    <PptxEditor
      file={file}
      readOnly
      toolbar={null}
      plugins={plugins}
      fonts={fonts}
      initialSlide={initial.current}
      onReady={() => ready(async () => ({ anchor: anchor.current }))}
      onError={onError}
    />
  );
}
