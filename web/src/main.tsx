import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "@/app";
import { Machines } from "@/components/machines";
import "./index.css";
import "./themes.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Machines>
      <App />
    </Machines>
  </StrictMode>,
);
