import { createRoot } from "react-dom/client";

import DocumentWindow from "../components/chat/document-window";

const token = location.hash.slice(1);
history.replaceState(null, "", location.pathname + location.search);
createRoot(document.getElementById("root")!).render(<DocumentWindow token={token} />);
