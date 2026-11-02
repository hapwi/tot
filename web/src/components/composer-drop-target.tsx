import { useRef, useState, type DragEvent } from "react";

/** File drags have protected contents until drop; attachment validation stays in attach. */
export function useComposerDropTarget(attach: (files: FileList) => unknown) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const reset = () => {
    depth.current = 0;
    setDragging(false);
  };
  return {
    dragging,
    handlers: {
      onDragEnter(event: DragEvent<HTMLFormElement>) {
        if (!event.dataTransfer.types.includes("Files")) return;
        depth.current++;
        setDragging(true);
      },
      onDragOver(event: DragEvent<HTMLFormElement>) {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      },
      onDragLeave() {
        depth.current = Math.max(0, depth.current - 1);
        if (!depth.current) setDragging(false);
      },
      onDrop(event: DragEvent<HTMLFormElement>) {
        reset();
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        void attach(event.dataTransfer.files);
      },
      onDragEnd: reset,
    },
  };
}

export function ComposerDropTarget({ dragging }: { dragging: boolean }) {
  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="tot-composer-drop-status">
      {dragging && <div className="tot-composer-drop-target">Drop file or image here</div>}
    </div>
  );
}
