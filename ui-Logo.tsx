import { useId } from "react";

/** Flex mark: a ribbon "F" in brushed metal. Swap with the final brand asset any time. */
export function FlexMark({ size = 28, glow = false, className = "" }: { size?: number; glow?: boolean; className?: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      className={`flex-mark ${className}`}
      style={glow ? { filter: "drop-shadow(0 0 14px rgba(230,230,220,.35))" } : undefined}
      aria-label="Flex"
    >
      <defs>
        <linearGradient id={`m${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset=".38" stopColor="#d4d4cf" />
          <stop offset=".62" stopColor="#8a8a85" />
          <stop offset="1" stopColor="#efefea" />
        </linearGradient>
        <linearGradient id={`s${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffffff" stopOpacity=".9" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
      </defs>
      {/* stem + top ribbon */}
      <path
        d="M14 52V29C14 18.5 21.5 11 32 11h21c-1.6 6.6-7.2 11-14 11h-7c-4.4 0-8 3.6-8 8v22c0 2.8-2.2 5-5 5s-5-2.2-5-5z"
        fill={`url(#m${id})`}
      />
      {/* middle ribbon */}
      <path d="M24 40.5V38c0-6.1 4.9-11 11-11h13c-1.5 6.3-7.1 10.5-13.6 10.5H27c-1.7 0-3 1.3-3 3z" fill={`url(#m${id})`} />
      {/* specular highlight */}
      <path d="M17 50V29.5C17 21 23 14 31.5 14H47" fill="none" stroke={`url(#s${id})`} strokeWidth="1.4" strokeLinecap="round" opacity=".55" />
    </svg>
  );
}
