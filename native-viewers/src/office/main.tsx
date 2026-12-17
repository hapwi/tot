import { createRoot } from "react-dom/client";
import Office from "./editor";

const ticket = history.state?.session ? "" : location.hash.slice(1);
history.replaceState(ticket ? null : history.state, "", location.pathname + location.search);
createRoot(document.getElementById("root")!).render(<Office ticket={ticket} />);
