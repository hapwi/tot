import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ComposerDropTarget,
  useComposerDropTarget,
} from "../../web/src/components/composer-drop-target";
import { useAttachmentDraft } from "../../web/src/components/composer";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupTextarea,
} from "../../web/src/components/ui/input-group";
import "../../web/src/index.css";

function Fixture() {
  const [error, setError] = useState("");
  const { photos, attach } = useAttachmentDraft(undefined, false, setError, "drop-check");
  const { dragging, handlers } = useComposerDropTarget(attach);
  return (
    <main className="tot-composer-shell mx-auto max-w-xl p-6">
      <form {...handlers} onSubmit={(event) => event.preventDefault()}>
        <InputGroup className="tot-composer-main rounded-2xl" data-dragging={dragging || undefined}>
          <ComposerDropTarget dragging={dragging} />
          <InputGroupTextarea
            aria-label="Message Tot"
            rows={1}
            className="min-h-10 px-4 pt-3 pb-1 text-sm"
            defaultValue="Keep my draft"
          />
          <InputGroupAddon
            align="block-end"
            data-toolbar
            className="flex w-full justify-between p-3"
          >
            <button type="button">Attach files</button>
            <button type="submit">Send</button>
          </InputGroupAddon>
        </InputGroup>
      </form>
      <output data-count>{photos.length}</output>
      <output data-error>{error}</output>
    </main>
  );
}
localStorage.clear();
createRoot(document.getElementById("root")!).render(<Fixture />);
