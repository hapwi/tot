import {
  LockIcon,
  LockOpenIcon,
  PenLineIcon,
  FastForwardIcon,
  type IconComponent,
} from "@/components/icons";

// Labels and order from T3 Code (https://github.com/pingdotgg/t3code, MIT License,
// Copyright (c) 2026 T3 Tools Inc.) apps/web/src/components/chat/runtimeModeConfig.ts at
// 130f4a2457172eb62bfd53ae9f5fa16cae8be5d5, ordered from most supervised to most permissive.
export const runtimeModeConfig: Record<
  string,
  { label: string; description: string; icon: IconComponent }
> = {
  "approval-required": {
    label: "Supervised",
    description: "Ask before commands and file changes.",
    icon: LockIcon,
  },
  "auto-accept-edits": {
    label: "Auto-accept edits",
    description: "Auto-approve edits, ask before other actions.",
    icon: PenLineIcon,
  },
  auto: {
    label: "Auto",
    description: "Supported providers approve routine actions; others still ask.",
    icon: FastForwardIcon,
  },
  "full-access": {
    label: "Full access",
    description: "Allow commands and edits without prompts.",
    icon: LockOpenIcon,
  },
};

const order = Object.keys(runtimeModeConfig);

export function runtimeModeLabel(mode: string) {
  return runtimeModeConfig[mode]?.label ?? mode.replaceAll("-", " ");
}

/** Modes the provider supports that stay within what the connection authorized. */
const rank = new Map(order.map((mode, index) => [mode, index]));

export function allowedRuntimeModes(supported: string[] | undefined, ceiling: string | undefined) {
  const modes = supported?.length ? supported : order;
  const limit = ceiling == null || ceiling === "" ? undefined : rank.get(ceiling);
  return modes.filter((mode) => {
    const index = rank.get(mode);
    return limit === undefined || index === undefined || index <= limit;
  });
}
