import type { AddKey } from "./workbench";
export const needsSearch = (count: number) => count > 10;
export function pickerCopy(key: AddKey) {
  switch (key) {
    case "browser":
      return {
        title: "Open a browser for…",
        placeholder: "Search projects…",
        empty: "No project matches.",
      };
    case "project":
      return {
        title: "Open which project?",
        placeholder: "Search projects…",
        empty: "No project matches.",
      };
    default:
      return { title: "Choose", placeholder: "Search…", empty: "Nothing matches." };
  }
}
