import { createAgent, registerTools } from "@ui-sdk/react/agent";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "@/app";
import { Machines } from "@/components/machines";
import "./index.css";
import "./themes.css";

const unregisterAgent = registerTools(createAgent(), { allow: (step) => !step.confirm });
if (import.meta.hot) import.meta.hot.dispose(unregisterAgent);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Machines>
      <App />
    </Machines>
  </StrictMode>,
);
