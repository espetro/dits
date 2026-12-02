import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { Button } from "./vendor/button";

interface CopyForAgentButtonProps {
  text: string;
  label?: string;
  copiedLabel?: string;
  className?: string;
}

/** One-click handoff copy: stable machine-checkable text, never secrets or transcripts. */
export function CopyForAgentButton({
  text,
  label = "Copy for your agent",
  copiedLabel = "Copied",
  className = "",
}: CopyForAgentButtonProps) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      onClick={() => {
        void navigator.clipboard?.writeText(text).catch(() => undefined);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      className={`h-auto min-h-11 rounded-xl border-line bg-surface px-5 py-3 text-sm font-medium text-ink hover:bg-elevated ${className}`}
    >
      {copied ? (
        <Check className="size-4" aria-hidden="true" />
      ) : (
        <Copy className="size-4" aria-hidden="true" />
      )}
      {copied ? copiedLabel : label}
    </Button>
  );
}
