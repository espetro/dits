import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AlertTriangle, Check, Loader2, Mic, Square } from "lucide-react";
import { useRef, useState } from "react";
import { FormattedMessage } from "react-intl";
import { useQuery } from "@tanstack/react-query";

import { FramedCard } from "../../components/framed-card";
import { Orb } from "../../components/orb";
import { StatusPill } from "../../components/status-pill";
import { Button } from "../../components/vendor/button";
import { useMountEffect } from "../../lib/use-mount-effect";
import { useLocale, withLocale } from "../../lib/locale-href";
import { getHealth } from "../../lib/api";
import {
  $providerProfile,
  $serverDriven,
  defaultProviderProfile,
  ensureRuntimeProbe,
} from "../../lib/runtime";
import { useHydrated, useSsrStore } from "../../lib/ssr";
import { SSR_SERVER_DRIVEN } from "../../lib/public-site";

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
type Readiness = "pending" | "ok" | "warn";

/** Pre-session microphone smoke check: explicit start, visible signal, explicit stop. */
function MicCheckPage() {
  const search = Route.useSearch();
  const locale = useLocale();
  const navigate = useNavigate();
  const hydrated = useHydrated();
  const serverDriven = useSsrStore($serverDriven, SSR_SERVER_DRIVEN);
  const clientOnly = !serverDriven;
  const profile = useSsrStore($providerProfile, defaultProviderProfile());
  const [phase, setPhase] = useState<MicPhase>(search.mic === "denied" ? "denied" : "idle");
  const [micPassed, setMicPassed] = useState(false);
  const [level, setLevel] = useState(0);
  const [peak, setPeak] = useState(0);
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const frameRef = useRef(0);

  useMountEffect(function probeRuntimeForCheck() {
    ensureRuntimeProbe();
  });

  const health = useQuery({
    queryKey: ["preflight-health"],
    queryFn: getHealth,
    enabled: hydrated && serverDriven,
    retry: false,
    refetchInterval: 10_000,
  });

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
      setMicPassed(true);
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
      setMicPassed(false);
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

  const modelReady: Readiness = clientOnly
    ? profile?.llm
      ? "ok"
      : "warn"
    : health.isPending
      ? "pending"
      : health.data?.checks.llm === "ok"
        ? "ok"
        : "warn";
  const voiceReady: Readiness = clientOnly
    ? profile?.llm
      ? "ok"
      : "warn"
    : health.isPending
      ? "pending"
      : health.data?.checks.voice_models === "ok"
        ? "ok"
        : "warn";
  const micReady: Readiness = micPassed
    ? "ok"
    : phase === "requesting"
      ? "pending"
      : phase === "denied" || phase === "error"
        ? "warn"
        : "pending";
  const ready = micPassed && modelReady === "ok" && voiceReady === "ok";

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
    <main className="ambient grain min-h-[calc(100dvh-4rem)] bg-ground px-5 py-10 text-ink md:py-14">
      <div className="mx-auto flex w-full max-w-3xl flex-col items-center text-center">
        <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted-ink">
          {search.session ? (
            <FormattedMessage id="check.stepOf" />
          ) : (
            <FormattedMessage id="check.kicker" />
          )}
        </p>
        <h1 className="mt-4 max-w-2xl font-body text-5xl font-medium tracking-[-0.045em] text-balance md:text-6xl">
          {ready ? (
            <FormattedMessage id="check.readyTitle" />
          ) : (
            <FormattedMessage id="check.title" />
          )}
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
                    : ready
                      ? "idle"
                      : "dim"
              }
              size={168}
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
              ) : micPassed ? (
                <FormattedMessage id="check.status.passed" />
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

            <div
              className="flex flex-wrap items-center justify-center gap-2.5"
              aria-label="preflight checks"
            >
              <ReadinessChip state={micReady} labelId="check.chip.microphone" />
              <ReadinessChip state={modelReady} labelId="check.chip.model" />
              <ReadinessChip state={voiceReady} labelId="check.chip.voice" />
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3 border-t border-line pt-5">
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
                  variant={search.session ? "outline" : "default"}
                  className={
                    search.session
                      ? "h-12 rounded-xl border-line bg-surface px-5 text-base hover:bg-elevated"
                      : "h-12 rounded-xl bg-ink px-6 text-base font-medium text-ground hover:bg-soft"
                  }
                >
                  <Mic className="size-4" aria-hidden="true" />
                  <FormattedMessage id="check.start" />
                </Button>
              )}

              {search.session ? (
                <>
                  <Button
                    type="button"
                    onClick={beginInterview}
                    disabled={!ready}
                    className="h-12 rounded-xl bg-ink px-6 text-base font-medium text-ground hover:bg-soft disabled:opacity-40"
                  >
                    <FormattedMessage id="check.begin" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={beginInterview}
                    className="h-12 rounded-xl px-4 text-base text-muted-ink hover:bg-elevated hover:text-ink"
                  >
                    <FormattedMessage id="check.continueTyping" />
                  </Button>
                </>
              ) : null}
            </div>
          </div>
        </FramedCard>
      </div>
    </main>
  );
}

function ReadinessChip({ state, labelId }: { state: Readiness; labelId: string }) {
  const Icon = state === "ok" ? Check : state === "pending" ? Loader2 : AlertTriangle;
  return (
    <span
      className={`inline-flex min-h-9 items-center gap-2 rounded-full border px-3.5 font-mono text-xs transition-colors ${
        state === "ok"
          ? "border-ok/30 bg-ok/10 text-ink"
          : state === "warn"
            ? "border-salmon/35 bg-salmon-wash text-salmon-text"
            : "border-line bg-surface text-muted-ink"
      }`}
    >
      <Icon
        className={`size-3.5 ${state === "pending" ? "animate-spin" : ""}`}
        aria-hidden="true"
      />
      <FormattedMessage id={labelId} />
    </span>
  );
}
