const { ipcRenderer }: typeof import("electron") = require("electron");
// No page API is exposed. Only trusted native interactions announce user activity.
for (const type of ["pointerdown", "wheel"])
  document.addEventListener(
    type,
    (event) => {
      if (event.isTrusted) ipcRenderer.send("tot:browser-human-input");
    },
    { capture: true, passive: true },
  );
