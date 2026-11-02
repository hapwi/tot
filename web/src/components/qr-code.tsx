import { useMemo } from "react";
import { encode } from "uqr";
import { cn } from "@/lib/utils";

/**
 * A scannable QR code. It is always dark on white with a quiet zone, whatever the theme, because
 * phone cameras and scanners read inverted or low-contrast codes poorly.
 */
export function QrCode({
  value,
  label,
  className,
}: {
  value: string;
  /** What the code holds, for assistive technology. */
  label: string;
  className?: string;
}) {
  const { size, path } = useMemo(() => {
    // Medium error correction keeps a long pairing link at a size phones resolve easily.
    const { data, size } = encode(value, { ecc: "M", border: 0 });
    let path = "";
    data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) path += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return { size, path };
  }, [value]);
  const quiet = 4;
  return (
    <div className={cn("rounded-xl bg-white p-2 shadow-xs ring-1 ring-black/10", className)}>
      <svg
        role="img"
        aria-label={label}
        viewBox={`${-quiet} ${-quiet} ${size + quiet * 2} ${size + quiet * 2}`}
        shapeRendering="crispEdges"
        className="block size-full"
      >
        <rect
          x={-quiet}
          y={-quiet}
          width={size + quiet * 2}
          height={size + quiet * 2}
          fill="#fff"
        />
        <path d={path} fill="#000" />
      </svg>
    </div>
  );
}
