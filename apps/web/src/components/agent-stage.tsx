import { FormattedMessage, useIntl } from "react-intl";
import { Orb } from "./orb";
import type { OrbState } from "./orb";

/**
 * AgentStage: compact stage row inside the conversation card — small orb
 * (~48-56px) + uppercase status word + 2-line fraunces live caption. The
 * caption holds the latest agent utterance so the question stays on screen
 * during user turns.
 */
export function AgentStage({
  phase,
  orbMuted,
  statusKey,
  caption,
}: {
  phase: string;
  orbMuted: boolean;
  statusKey: string;
  caption: string;
}) {
  const intl = useIntl();
  return (
    <section
      aria-label={intl.formatMessage({ id: "a11y.agentStage" })}
      className="flex items-center gap-3 border-b border-hairline px-0.5 pb-3"
    >
      <Orb
        state={orbMuted ? "muted" : orbStateForPhase(phase)}
        size={56}
        className="size-12 shrink-0 md:size-14"
        ariaLabel={`agent ${phase}`}
      />
      <div className="min-w-0">
        <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-espresso-soft">
          <FormattedMessage id={statusKey} />
        </p>
        {caption && (
          <p className="line-clamp-2 font-display text-sm leading-snug text-espresso">{caption}</p>
        )}
      </div>
    </section>
  );
}

function orbStateForPhase(phase: string): OrbState {
  if (phase === "agent_speaking" || phase === "speaking") return "speaking";
  if (phase === "thinking") return "thinking";
  if (phase === "user_speaking" || phase === "listening") return "listening";
  return "idle";
}
