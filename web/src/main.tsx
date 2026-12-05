import { createAgent, registerTools } from "@ui-sdk/react/agent";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";

import { App } from "@/app";
import { Machines } from "@/components/machines";
import "./index.css";
import "./themes.css";

const root = createRoot(document.getElementById("root")!);
if (new URLSearchParams(location.search).has("pdf-preview")) {
  const token = location.hash.slice(1);
  history.replaceState(null, "", location.pathname + "?pdf-preview");
  const DocumentWindow = lazy(() => import("@/components/chat/document-window"));
  // The token is single-use, so this window does not double-run the claim in development.
  root.render(
    <Suspense fallback={<p role="status">Opening PDF…</p>}>
      <DocumentWindow token={token} />
    </Suspense>,
  );
} else {
  const unregisterAgent = registerTools(createAgent(), { allow: (step) => !step.confirm });
  if (import.meta.hot) import.meta.hot.dispose(unregisterAgent);
  root.render(
    <StrictMode>
      <Machines>
        <App />
      </Machines>
    </StrictMode>,
  );
}
