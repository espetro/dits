import type { ReactNode } from "react";

interface StatusPillProps {
  children: ReactNode;
  tone?: "live" | "muted" | "warn" | "neutral";
  dark?: boolean;
}

/** Compact live-state pill used under the session orb and on checks. */
export function StatusPill({ children, tone = "neutral", dark = false }: StatusPillProps) {
  const dot =
    tone === "live"
      ? "bg-salmon"
      : tone === "warn"
        ? "bg-salmon-text"
        : tone === "muted"
          ? "bg-night-muted"
          : dark
            ? "bg-night-muted"
            : "bg-espresso-faint";
  return (
    <span
      className={`inline-flex h-8 min-w-32 items-center justify-center gap-2 rounded-full border px-4 font-body text-sm font-medium capitalize ${
        dark
          ? "border-night-line bg-night-raised text-night-ink"
          : "border-line bg-surface text-ink"
      }`}
    >
      <span className={`size-2 rounded-full ${dot}`} aria-hidden="true" />
      {children}
    </span>
  );
}
