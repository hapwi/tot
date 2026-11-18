import type { CompanionColor } from "@/lib/api";

/**
 * Development builds always show the name "Dev Tot" so they are never mistaken for the installed
 * app. Display only: saved preferences and the host's identity keep the user's own choices.
 */
export const devLook = import.meta.env.DEV
  ? {
      nickname: "Dev Tot",
      accent: "amber" as CompanionColor,
    }
  : null;
