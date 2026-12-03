import { Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { FormattedMessage, useIntl } from "react-intl";
import { useState } from "react";
import type { ReactNode } from "react";
import { InstallDialog } from "./install-dialog";
import { Button } from "./vendor/button";
import { FramedCard } from "./framed-card";
import { useLocale, withLocale } from "../lib/locale-href";
import { isPublicSite } from "../lib/public-site";
import { useHydrated } from "../lib/ssr";
import { useMountEffect } from "../lib/use-mount-effect";

const PERSONA_KEYS = [
  "landing.persona.hiringManager",
  "landing.persona.investor",
  "landing.persona.examiner",
  "landing.persona.customer",
] as const;

/**
 * Revision 3 landing: one typographic thesis, one mechanism demonstration.
 * The rotating persona chip is the single expressive element; everything else
 * stays quiet and forward-only.
 */
export function LandingPage() {
  const locale = useLocale();
  const intl = useIntl();
  const [personaIndex, setPersonaIndex] = useState(0);
  const [installOpen, setInstallOpen] = useState(false);
  const publicSite = useHydrated() && isPublicSite();

  useMountEffect(function rotateLandingPersonas() {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setInterval(() => {
      setPersonaIndex((index) => (index + 1) % PERSONA_KEYS.length);
    }, 2600);
    return function stopLandingPersonaRotation() {
      clearInterval(timer);
    };
  });

  return (
    <div className="ambient grain min-h-[calc(100dvh-4rem)] bg-ground">
      <main className="relative z-10 mx-auto flex w-full max-w-6xl flex-col items-center px-5 pb-20 pt-16 text-center md:pt-24">
        <h1 className="rise-in max-w-5xl font-body text-[clamp(3.4rem,8vw,7.5rem)] font-medium leading-[0.95] tracking-[-0.055em] text-balance">
          <FormattedMessage id="landing.headingBefore" />{" "}
          <span className="relative inline-flex h-[1.05em] min-w-[3.4em] overflow-hidden rounded-2xl bg-salmon px-[0.16em] align-[-0.12em] text-ink shadow-[0_16px_44px_-18px_rgb(163_52_52/0.55)]">
            <span
              key={personaIndex}
              className="rise-in block truncate px-[0.08em] text-center text-[0.88em] leading-[1.16]"
            >
              {intl.formatMessage({ id: PERSONA_KEYS[personaIndex] })}
            </span>
          </span>
        </h1>

        <p
          className="rise-in mt-8 max-w-xl text-lg leading-relaxed text-muted-ink md:text-xl"
          style={{ "--rise-delay": "100ms" } as React.CSSProperties}
        >
          <FormattedMessage id="landing.revisionSub" />
        </p>

        <div
          className="rise-in mt-10 flex flex-col items-center gap-2"
          style={{ "--rise-delay": "180ms" } as React.CSSProperties}
        >
          <Link
            to={withLocale(locale, "/setup")}
            className="group inline-flex min-h-14 items-center gap-3 rounded-xl bg-ink px-7 py-4 text-base font-medium text-ground transition-transform hover:-translate-y-0.5 active:translate-y-0"
          >
            <FormattedMessage id="landing.cta" />
            <ArrowRight
              className="size-4 transition-transform group-hover:translate-x-1"
              aria-hidden="true"
            />
          </Link>
          {publicSite ? (
            <Button
              type="button"
              variant="link"
              onClick={() => setInstallOpen(true)}
              className="h-auto min-h-11 px-3 text-sm text-muted-ink decoration-line underline-offset-4 hover:text-ink"
            >
              <FormattedMessage id="landing.install.download" />
            </Button>
          ) : null}
        </div>

        {publicSite ? <InstallDialog open={installOpen} onOpenChange={setInstallOpen} /> : null}

        <div
          className="rise-in mt-16 w-full max-w-4xl"
          style={{ "--rise-delay": "280ms" } as React.CSSProperties}
        >
          <FramedCard className="grid grid-cols-1 items-center gap-5 p-5 text-left md:grid-cols-[1fr_72px_1fr] md:p-6">
            <MechanismBubble label={intl.formatMessage({ id: "landing.mechanism.you" })}>
              <FormattedMessage
                id="landing.mechanism.answer"
                values={{
                  mark: (chunks: ReactNode) => (
                    <mark key="mark" className="rounded-md bg-salmon-wash px-1.5 py-0.5 text-ink">
                      {chunks}
                    </mark>
                  ),
                }}
              />
            </MechanismBubble>
            <div className="relative hidden h-px bg-line md:block" aria-hidden="true">
              <span className="absolute -top-[5px] left-0 size-2.5 animate-[landing-wire_1.8s_var(--ease-out-expo)_infinite] rounded-full bg-salmon" />
            </div>
            <MechanismBubble label={intl.formatMessage({ id: "landing.mechanism.them" })} muted>
              <FormattedMessage id="landing.mechanism.followup" />
            </MechanismBubble>
          </FramedCard>
        </div>
      </main>
      <style>{`@keyframes landing-wire{0%{left:0;opacity:0}15%{opacity:1}85%{opacity:1}100%{left:calc(100% - 10px);opacity:0}}`}</style>
    </div>
  );
}

function MechanismBubble({
  label,
  muted = false,
  children,
}: {
  label: string;
  muted?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={muted ? "opacity-80" : ""}>
      <span className="mb-2 block font-mono text-[11px] uppercase tracking-[0.12em] text-muted-ink">
        {label}
      </span>
      <p className="min-h-20 text-lg leading-snug tracking-[-0.02em] text-ink md:text-xl">
        {children}
      </p>
    </div>
  );
}
