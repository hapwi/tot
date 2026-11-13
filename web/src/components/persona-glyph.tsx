import { HugeiconsIcon } from "@hugeicons/react";
import type { PersonaIconKey } from "../../../src/shared/act-as-icons.ts";
import { personaGlyphs } from "@/lib/act-as-icons";
export function PersonaGlyph({
  name,
  className,
}: {
  name: string | null | undefined;
  className?: string;
}) {
  const key = name?.startsWith("hi:") ? (name.slice(3) as PersonaIconKey) : null;
  return (
    <HugeiconsIcon
      icon={(key && personaGlyphs[key]) || personaGlyphs.acting}
      strokeWidth={1.75}
      className={className}
    />
  );
}
