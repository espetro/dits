import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Mic, Square } from "lucide-react";
import { useRef, useState } from "react";
import { FormattedMessage } from "react-intl";

import { FramedCard } from "../../components/framed-card";
import { Orb } from "../../components/orb";
import { StatusPill } from "../../components/status-pill";
import { Button } from "../../components/vendor/button";
import { useMountEffect } from "../../lib/use-mount-effect";
import { useLocale, withLocale } from "../../lib/locale-href";

interface CheckSearch {
  session?: string;
  mic?: string;
}

export const Route = createFileRoute("/{-$locale}/check")({
  validateSearch: (search: Record<string, unknown>): CheckSearch => ({
    session: typeof search.session === "string" ? search.session : undefined,
    mic: typeof search.mic === "string" ? search.mic : undefined,
  }),
  component: MicCheckPage,
});

type MicPhase = "idle" | "requesting" | "live" | "denied" | "error";

/** Pre-session microphone smoke check: explicit start, visible signal, explicit stop. */
function MicCheckPage() {
  const search = Route.useSearch();
  const locale = useLocale();
  const navigate = useNavigate();
  const [phase, setPhase] = useState<MicPhase>(search.mic === "denied" ? "denied" : "idle");
  const [level, setLevel] = useState(0);
  const [peak, setPeak] = useState(0);
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const frameRef = useRef(0);

  const stopMicTest = () => {
    cancelAnimationFrame(frameRef.current);
    for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    streamRef.current = null;
    void audioContextRef.current?.close().catch(() => undefined);
    audioContextRef.current = null;
    setPhase((current) => (current === "live" || current === "requesting" ? "idle" : current));
    setLevel(0);
  };

  useMountEffect(function cleanupMicCheckOnUnmount() {
    return function cleanupMicCheckStream() {
      cancelAnimationFrame(frameRef.current);
      for (const track of streamRef.current?.getTracks() ?? []) track.stop();
      void audioContextRef.current?.close().catch(() => undefined);
    };
  });

  const startMicTest = async () => {
    setPhase("requesting");
    setPeak(0);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const audioContext = new AudioContext();
      audioContextRef.current = audioContext;
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 512;
      audioContext.createMediaStreamSource(stream).connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      const sample = () => {
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const value of samples) {
          const centered = (value - 128) / 128;
          sum += centered * centered;
        }
        const nextLevel = Math.min(1, Math.sqrt(sum / samples.length) * 4);
        setLevel(nextLevel);
        setPeak((current) => Math.max(current, nextLevel));
        frameRef.current = requestAnimationFrame(sample);
      };
      setPhase("live");
      sample();
    } catch (error) {
      stopMicTest();
      setPhase(
        error instanceof DOMException && error.name === "NotAllowedError" ? "denied" : "error",
      );
    }
  };

  const beginInterview = () => {
    if (!search.session) return;
    stopMicTest();
    void navigate({ href: withLocale(locale, `/interview/${search.session}`) });
  };

  const bars = Array.from({ length: 32 }, (_, index) => {
    const threshold = (index + 1) / 32;
    const active = level >= threshold;
    const peaked = !active && peak >= threshold;
    return (
      <span
        key={index}
        className={`w-full rounded-full transition-colors ${
          active ? "bg-salmon" : peaked ? "bg-salmon/30" : "bg-line"
        }`}
        style={{ height: `${14 + Math.sin((index / 31) * Math.PI) * 28}px` }}
      />
    );
  });

  return (
    <main className="ambient grain min-h-[calc(100dvh-4rem)] bg-ground px-5 py-10 text-ink md:py-16">
      <div className="mx-auto flex w-full max-w-3xl flex-col items-center text-center">
        <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted-ink">
          <FormattedMessage id="check.kicker" />
        </p>
        <h1 className="mt-3 max-w-2xl font-body text-5xl font-medium tracking-[-0.045em] text-balance md:text-6xl">
          <FormattedMessage id="check.title" />
        </h1>
        <p className="mt-5 max-w-xl text-lg leading-relaxed text-muted-ink">
          <FormattedMessage id="check.body" />
        </p>

        <FramedCard className="mt-10 w-full p-5 md:p-7">
          <div className="flex flex-col items-center gap-6">
            <Orb
              state={
                phase === "live"
                  ? "listening"
                  : phase === "denied" || phase === "error"
                    ? "warn"
                    : "idle"
              }
              size={148}
              ariaLabel="microphone check status"
            />
            <StatusPill
              tone={
                phase === "live"
                  ? "live"
                  : phase === "denied" || phase === "error"
                    ? "warn"
                    : "neutral"
              }
            >
              {phase === "live" ? (
                <FormattedMessage id="check.status.live" />
              ) : phase === "requesting" ? (
                <FormattedMessage id="check.status.requesting" />
              ) : phase === "denied" ? (
                <FormattedMessage id="check.status.denied" />
              ) : phase === "error" ? (
                <FormattedMessage id="check.status.error" />
              ) : (
                <FormattedMessage id="check.status.idle" />
              )}
            </StatusPill>

            <div
              className="flex h-16 w-full max-w-xl items-center gap-1"
              role="meter"
              aria-label="microphone level"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(level * 100)}
            >
              {bars}
            </div>

            <div className="grid w-full gap-3 text-left sm:grid-cols-3">
              <CheckStep n="01" id="check.step1" />
              <CheckStep n="02" id="check.step2" />
              <CheckStep n="03" id="check.step3" />
            </div>

            {phase === "live" ? (
              <Button
                type="button"
                onClick={stopMicTest}
                variant="outline"
                className="h-12 rounded-xl border-line bg-surface px-5 text-base hover:bg-elevated"
              >
                <Square className="size-4" aria-hidden="true" />
                <FormattedMessage id="check.stop" />
              </Button>
            ) : (
              <Button
                type="button"
                onClick={() => void startMicTest()}
                disabled={phase === "requesting"}
                className="h-12 rounded-xl bg-ink px-6 text-base font-medium text-ground hover:bg-soft"
              >
                <Mic className="size-4" aria-hidden="true" />
                <FormattedMessage id="check.start" />
              </Button>
            )}

            {search.session ? (
              <div className="flex flex-wrap items-center justify-center gap-3 border-t border-line pt-5">
                <Button
                  type="button"
                  onClick={beginInterview}
                  disabled={phase !== "live"}
                  className="h-12 rounded-xl bg-ink px-6 text-base font-medium text-ground hover:bg-soft disabled:opacity-40"
                >
                  <FormattedMessage id="check.begin" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={beginInterview}
                  className="h-12 rounded-xl border-line bg-surface px-5 text-base hover:bg-elevated"
                >
                  <FormattedMessage id="check.continueTyping" />
                </Button>
              </div>
            ) : null}
          </div>
        </FramedCard>
      </div>
    </main>
  );
}

function CheckStep({ n, id }: { n: string; id: string }) {
  return (
    <div className="rounded-xl bg-elevated p-4">
      <span className="font-mono text-xs text-salmon-text">{n}</span>
      <p className="mt-2 text-sm leading-relaxed text-soft">
        <FormattedMessage id={id} />
      </p>
    </div>
  );
}
