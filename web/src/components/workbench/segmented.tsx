import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

export type SegmentOption<T extends string> = {
  value: T;
  label: ReactNode;
  disabled?: boolean;
  title?: string;
};

/** A labelled single-choice control for secondary options such as Changes scope. */
export function Segmented<T extends string>({
  value,
  options,
  label,
  onChange,
  className,
}: {
  value: T;
  options: readonly SegmentOption<T>[];
  label: string;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <ToggleGroup
      type="single"
      value={value}
      aria-label={label}
      variant="outline"
      size="sm"
      spacing={1}
      loop
      className={cn("min-w-0 shrink-0", className)}
      onValueChange={(next) => {
        const option = options.find((option) => option.value === next && !option.disabled);
        if (option) onChange(option.value);
      }}
    >
      {options.map((option) => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          title={option.title}
        >
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
