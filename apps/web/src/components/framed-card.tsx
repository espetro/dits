import type { ReactNode } from "react";

interface FramedCardProps {
  children: ReactNode;
  className?: string;
  compact?: boolean;
}

/** Revision 3 recessed frame: raised white card inside the warm ground. */
export function FramedCard({ children, className = "", compact = false }: FramedCardProps) {
  return (
    <div className={`${compact ? "framed-card-compact" : "framed-card"} ${className}`}>
      {children}
    </div>
  );
}
