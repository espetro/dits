import { createFileRoute, useBlocker, useNavigate } from "@tanstack/react-router";
import { useLocale, withLocale } from "../../lib/locale-href";
import { useQuery } from "@tanstack/react-query";
import { useStore } from "@nanostores/react";
import { useHydrated, useSsrStore } from "../../lib/ssr";
import * as React from "react";
import { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "../../components/dialog";
import { useVoice } from "../../lib/voice/use-voice";
import { FormattedMessage, useIntl } from "react-intl";
import { toast } from "sonner";
import {
  getSession,
  getTurns,
  postTextTurn,
  pushToolState,
  replayPendingTurns,
} from "../../lib/api";
import { getClientSession, getClientTurns, setClientSessionStatus } from "../../lib/opfs-store";
import { $clientTurns, resetClientSession } from "../../lib/agent/session-store";
import { $serverDriven } from "../../lib/runtime";
import { Button } from "../../components/vendor/button";
import { Input } from "../../components/vendor/input";
import { Keyboard, List, Mic, MicOff, PanelLeft, X } from "lucide-react";
import { Orb, orbStateForPhase } from "../../components/orb";
import { ToolDock } from "../../components/tool-dock";
import { TranscriptPane, turnTag } from "../../components/transcript-pane";
import { codeMessage } from "../../lib/errors";
import { dockSpecs } from "../../lib/tools/registry";
import { DEFAULT_SESSION_TOOLS } from "@di/shared";
import { SSR_SERVER_DRIVEN } from "../../lib/public-site";
import {
  $codeBuffer,
  $editorBuffer,
  $question,
  $questionCount,
  $whiteboard,
  codeToolReadout,
  resetQuestion,
} from "../../stores/session";

interface InterviewSearch {
  tool?: string;
  drawer?: boolean;
  muted?: boolean;
  workspace?: boolean;
}

function searchBool(value: unknown): boolean | undefined {
  if (value === true || value === "1" || value === "true") return true;
  if (value === false || value === "0" || value === "false") return false;
  return undefined;
}

export const Route = createFileRoute("/{-$locale}/interview/$id")({
  component: Interview,
  // In-call panels, mute and the active dock tab live in the URL.
  validateSearch: (search: Record<string, unknown>): InterviewSearch => ({
    tool: typeof search.tool === "string" ? search.tool : undefined,
    drawer: searchBool(search.drawer),
    muted: searchBool(search.muted),
    workspace: searchBool(search.workspace),
  }),
});

/** Countdown anchored to the real interview start; a reload keeps real elapsed time. */
function useCountdown(durationMin: number, startedAt?: string) {
  const mountAt = useRef(Date.now());
  const [secsLeft, setSecsLeft] = useState(durationMin * 60);
  useEffect(() => {
    const t = setInterval(() => {
      const parsed = startedAt ? Date.parse(startedAt) : NaN;
      const start = Number.isNaN(parsed) ? mountAt.current : parsed;
      setSecsLeft(Math.max(0, durationMin * 60 - Math.floor((Date.now() - start) / 1000)));
    }, 1000);
    return () => clearInterval(t);
  }, [durationMin, startedAt]);
  return secsLeft;
}

const phaseKeys: Record<string, string> = {
  listening: "interview.phase.listening",
  user_speaking: "interview.phase.userSpeaking",
  thinking: "interview.phase.thinking",
  agent_speaking: "interview.phase.agentSpeaking",
  interrupted: "interview.phase.interrupted",
};

const ACTIVE_STATUSES = new Set(["created", "interviewing"]);

function useMediaQuery(query: string): boolean {
  return React.useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** Revision 3 caption: the current question resolves word by word. */
function WordCaption({ text }: { text: string }) {
  const words = React.useMemo(() => text.split(/\s+/).filter(Boolean), [text]);
  return (
    <p
      key={text}
      aria-label={text}
      aria-live="polite"
      className="min-h-[5.2em] text-center text-[clamp(1.45rem,2.7vw,2.35rem)] font-light leading-[1.28] tracking-[-0.02em] text-night-ink"
    >
      <span aria-hidden="true">
        {words.map((word, index) => (
          <span
            key={`${index}-${word}`}
            className="caption-word"
            style={{ animationDelay: `${Math.min(index * 42, 1800)}ms` }}
          >
            {word}{" "}
          </span>
        ))}
      </span>
    </p>
  );
}

function Interview() {
  const { id } = Route.useParams();
  const hydrated = useHydrated();
  const serverDriven = useSsrStore($serverDriven, SSR_SERVER_DRIVEN);
  const clientOnly = !serverDriven;
  const { data: session } = useQuery({
    queryKey: ["session", id, serverDriven],
    queryFn: () => (clientOnly ? getClientSession(id) : getSession(id)),
    enabled: hydrated,
  });

  // Persisted runtime state is only truthful after hydration. Defer the live
  // mount until then: otherwise the SSR server default can boot a server
  // driver (or fire server queries) on a static client-only page.
  if (!hydrated) return <div className="ambient grain h-[100dvh] bg-cream" />;

  // Ended-session re-entry: a finished/reported/discarded session renders a
  // read-only summary instead of booting a dead voice socket (p3-25).
  if (session && !ACTIVE_STATUSES.has(session.status)) {
    return <InterviewEnded id={id} clientOnly={clientOnly} />;
  }
  return <InterviewLive id={id} clientOnly={clientOnly} />;
}

/** Read-only summary for re-entering a session that already ended. */
function InterviewEnded({ id, clientOnly }: { id: string; clientOnly: boolean }) {
  const intl = useIntl();
  const locale = useLocale();
  const navigate = useNavigate();
  const { data: session } = useQuery({
    queryKey: ["session", id, clientOnly],
    queryFn: () => (clientOnly ? getClientSession(id) : getSession(id)),
  });
  const { data: turns } = useQuery({
    queryKey: ["ended-turns", id, clientOnly],
    queryFn: () => (clientOnly ? getClientTurns(id) : getTurns(id)),
  });
  return (
    <div className="ambient grain flex min-h-[100dvh] flex-col bg-cream">
      <header className="flex items-center justify-between px-4 py-3 md:px-8">
        <h1 className="min-w-0 truncate font-display text-base font-semibold">
          {session?.title ?? "…"}
        </h1>
        <span className="font-mono text-[10px] uppercase tracking-wide text-espresso-soft">
          <FormattedMessage id="interview.endedBadge" />
        </span>
      </header>
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-4 pb-8">
        <p className="text-sm text-espresso-soft">
          <FormattedMessage id="interview.endedBody" />
        </p>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto rounded-card bg-paper p-4 ring-1 ring-hairline">
          {(turns ?? []).map((t) => (
            <div
              key={t.id}
              className={`rounded-2xl px-3 py-2 text-sm ${t.speaker === "agent" ? "bg-persimmon-faint" : "bg-white/70"}`}
            >
              <span className="block text-[10px] uppercase tracking-wider text-espresso-soft">
                {turnTag(intl, t)}
              </span>
              {t.text}
            </div>
          ))}
          {(turns ?? []).length === 0 && (
            <p className="text-sm text-espresso-soft">
              <FormattedMessage id="interview.endedEmpty" />
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-3">
          <Button
            onClick={() => navigate({ href: withLocale(locale, `/report/${id}`) })}
            className="h-11 flex-1 rounded-full bg-espresso px-5 text-cream shadow-none transition-all duration-500 hover:bg-persimmon active:scale-[0.97] sm:flex-none"
          >
            <FormattedMessage id="interview.viewReport" />
          </Button>
          <Button
            onClick={() => navigate({ href: withLocale(locale, "/setup") })}
            className="h-11 flex-1 rounded-full bg-white px-5 text-espresso ring-1 ring-hairline shadow-none transition-all duration-500 hover:ring-persimmon/50 active:scale-[0.97] sm:flex-none"
          >
            <FormattedMessage id="interview.newSession" />
          </Button>
        </div>
      </main>
    </div>
  );
}

function InterviewLive({ id, clientOnly }: { id: string; clientOnly: boolean }) {
  const intl = useIntl();
  const locale = useLocale();
  const navigate = useNavigate();
  const search = Route.useSearch();
  const tool = search.tool;
  const { data: session } = useQuery({
    queryKey: ["session", id, clientOnly],
    queryFn: () => (clientOnly ? getClientSession(id) : getSession(id)),
  });
  const { data: polledTurns } = useQuery({
    queryKey: ["turns", id],
    queryFn: () => getTurns(id),
    refetchInterval: 2000,
    enabled: !clientOnly,
  });
  const clientTurns = useStore($clientTurns);
  const turns = clientOnly ? clientTurns : polledTurns;
  const question = useStore($question);
  const questionCount = useStore($questionCount);

  // hydrate persisted state on mount: a reload must not wipe the visible
  // transcript (p0.9). server mode polls turns from the API instead.
  const hydratedRef = useRef(false);
  useEffect(() => {
    if (!clientOnly || hydratedRef.current) return;
    hydratedRef.current = true;
    resetClientSession();
    resetQuestion();
    void setClientSessionStatus(id, "interviewing").catch(() => undefined);
    void getClientTurns(id).then((persisted) => {
      $clientTurns.set([...persisted, ...$clientTurns.get()]);
    });
  }, [id, clientOnly]);
  const muted = search.muted === true;
  const isDesktop = useMediaQuery("(min-width: 1024px)");
  const drawerVisible = search.drawer ?? isDesktop;
  const desktopDrawerOpen = search.drawer ?? true;
  const mobileDrawerOpen = search.drawer === true;
  const workspaceOpen = search.workspace === true;
  const [confirmEndOpen, setConfirmEndOpen] = useState(false);
  const [showSlowHint, setShowSlowHint] = useState(false);
  const typeInputRef = useRef<HTMLInputElement | null>(null);
  // stage-caption fallback: when the agent never calls update_question
  // (text-only providers, kickoff answers), show the latest agent turn.
  const latestAgentText = [...(turns ?? [])].reverse().find((t) => t.speaker === "agent")?.text;
  const caption = latestAgentText || question.text;
  const noQuestionYet = !caption;
  // cold-start fallback: if the agent hasn't asked anything after 15s
  // (e.g. mic never picked the candidate up), surface a type-instead hint.
  useEffect(() => {
    if (!noQuestionYet) {
      setShowSlowHint(false);
      return;
    }
    const t = setTimeout(() => setShowSlowHint(true), 15_000);
    return () => clearTimeout(t);
  }, [noQuestionYet]);
  const editor = useStore($editorBuffer);
  const whiteboard = useStore($whiteboard);
  const codeBuffer = useStore($codeBuffer);
  const voice = useVoice(id, muted);
  // p1.14 voice->text degradation: a voice failure (mic denied, unsupported
  // browser, ws down) immediately offers the type-instead path instead of
  // waiting the 15s slow-start grace. Typed turns persist the same way.
  useEffect(() => {
    if (voice.status === "error") setShowSlowHint(true);
  }, [voice.status]);
  const statusKey =
    voice.status === "error"
      ? "interview.voiceError"
      : voice.status === "reconnecting"
        ? "interview.voiceReconnecting"
        : voice.status === "connected"
          ? (phaseKeys[voice.phase] ?? "interview.voiceConnected")
          : voice.status === "connecting"
            ? "interview.voiceConnecting"
            : "interview.voiceIdle";

  // retry the voice driver after an error (p0.2); transcript stays intact
  const [restarting, setRestarting] = useState(false);
  async function retryVoice() {
    setRestarting(true);
    try {
      await voice.restart();
    } finally {
      setRestarting(false);
    }
  }

  // replay text turns that never reached the server (p0.5), once per mount
  const replayedRef = useRef(false);
  useEffect(() => {
    if (replayedRef.current) return;
    replayedRef.current = true;
    void replayPendingTurns(id).catch(() => undefined);
  }, [id]);

  // global toast on voice failure (barge-in aborts are filtered at the driver
  // level and never reach onError)
  const voiceErroredRef = React.useRef(false);
  React.useEffect(() => {
    if (voice.status === "error") {
      if (!voiceErroredRef.current) {
        voiceErroredRef.current = true;
        toast.error(intl.formatMessage({ id: "interview.voiceErrorToast" }), {
          description: voice.error ? codeMessage(intl, voice.error) : undefined,
          action: {
            label: intl.formatMessage({ id: "interview.voiceRetry" }),
            onClick: () => void retryVoice(),
          },
        });
      }
    } else {
      voiceErroredRef.current = false;
    }
  }, [voice.status, voice.error, intl]);

  const sessionTools = session?.tools ?? DEFAULT_SESSION_TOOLS;
  const specs = dockSpecs(sessionTools, clientOnly);
  const activeTool = specs.some((s) => s.id === tool) ? tool! : (specs[0]?.id ?? "editor");

  // Mirror browser-held tool content to di so the voice agent can read it.
  // Client-only mode's tool executors read the stores in-process, so there
  // is nothing to push.
  useEffect(() => {
    if (clientOnly) return;
    const t = setTimeout(() => {
      const state: Record<string, string> = {};
      for (const toolId of Object.keys(sessionTools)) {
        state[toolId] =
          toolId === "editor"
            ? editor
            : toolId === "whiteboard"
              ? whiteboard
              : toolId === "code"
                ? codeToolReadout()
                : "";
      }
      pushToolState(id, state).catch(() => {});
    }, 1000);
    return () => clearTimeout(t);
  }, [id, editor, whiteboard, codeBuffer, clientOnly, sessionTools]);

  const durationSecs = (session?.duration_min ?? 30) * 60;
  const secsLeft = useCountdown(session?.duration_min ?? 30, session?.started_at);
  const fmt = (s: number) =>
    `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  const elapsed = fmt(Math.min(durationSecs, durationSecs - secsLeft));
  const total = fmt(durationSecs);
  const wrapping = secsLeft <= 120;

  // Back-guard + end-early confirmations both navigate to /finish; the
  // bypass ref lets intentional exits through the blocker (p3-19/25).
  const bypassNavRef = useRef(false);
  const goFinish = React.useCallback(() => {
    bypassNavRef.current = true;
    navigate({ href: withLocale(locale, `/finish/${id}`) });
  }, [navigate, locale, id]);

  useEffect(() => {
    if (secsLeft === 0) goFinish();
  }, [secsLeft, goFinish]);

  const blocker = useBlocker({
    // same-path navigations (?tool= dock tab switches) are in-page — only
    // real leaves trigger the guard
    shouldBlockFn: ({ current, next }) =>
      !bypassNavRef.current && next.pathname !== current.pathname,
    enableBeforeUnload: true,
    withResolver: true,
  });

  async function sendText(raw: string) {
    const t = raw.trim();
    if (!t) return;
    // typed turns reach the agent: ws message when voice is up (both modes),
    // durable REST write only as a degraded-path fallback in server mode.
    if (
      clientOnly ||
      voice.status === "connected" ||
      voice.status === "connecting" ||
      voice.status === "reconnecting"
    ) {
      voice.sendText(t);
    } else {
      await postTextTurn(id, t);
    }
  }

  const [typing, setTyping] = useState(false);

  function focusTypeInput() {
    setTyping(true);
    setTimeout(() => typeInputRef.current?.focus(), 50);
  }

  function submitTyped(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = typeInputRef.current;
    if (!input?.value.trim()) return;
    void sendText(input.value);
    input.value = "";
    input.focus();
  }

  const setSearch = (patch: Partial<InterviewSearch>) => {
    void navigate({ to: ".", search: { ...search, ...patch }, replace: true });
  };

  const stagePadding = `${desktopDrawerOpen ? "lg:pr-[390px]" : "lg:pr-6"} ${
    workspaceOpen ? "lg:pl-[430px]" : "lg:pl-6"
  }`;
  const dockIconButton =
    "size-12 rounded-full bg-transparent p-0 text-night-ink shadow-none ring-0 transition-all duration-300 hover:bg-white/10 active:scale-[0.94]";
  const orbState =
    muted || voice.status === "error"
      ? "muted"
      : voice.status === "connected"
        ? orbStateForPhase(voice.phase)
        : "dim";

  return (
    <div className="flex h-[calc(100dvh-4rem)] flex-col overflow-hidden bg-night text-night-ink">
      <main className="relative min-h-0 flex-1 overflow-hidden">
        <section
          aria-label={intl.formatMessage({ id: "interview.conversation" })}
          className={`absolute inset-0 grid grid-rows-[1fr_auto_1fr] justify-items-center px-5 pb-32 pt-3 transition-[padding] duration-700 ease-out-expo ${stagePadding}`}
        >
          <div className="flex min-h-0 items-end justify-center self-end">
            <Orb
              state={orbState}
              size="responsive"
              onClick={() => voice.interrupt()}
              ariaLabel={intl.formatMessage({ id: "interview.interruptAgent" })}
              className="size-[min(42vh,440px)] max-w-[74vw] cursor-pointer transition-transform duration-700 ease-out-expo hover:scale-[1.015]"
            />
          </div>

          <div className="mt-1 flex flex-col items-center gap-2">
            <p className="h-5 text-center font-mono text-xs font-medium uppercase tracking-[0.14em] text-salmon">
              <FormattedMessage id={muted ? "interview.phase.muted" : statusKey} />
            </p>
            <div className="flex max-w-[86vw] items-center justify-center gap-4 text-center font-mono text-xs tabular-nums text-night-muted sm:text-sm">
              <span className="truncate text-night-ink">
                {questionCount > 0
                  ? intl.formatMessage({ id: "interview.questionN" }, { n: questionCount })
                  : (session?.title ?? "")}
              </span>
              {question.hints[0] ? (
                <span className="hidden max-w-56 truncate sm:inline">{question.hints[0]}</span>
              ) : null}
              <span className={wrapping ? "text-salmon" : undefined}>
                {elapsed} / {total}
              </span>
            </div>
            {voice.status === "error" ? (
              <Button
                variant="outline"
                size="sm"
                disabled={restarting}
                onClick={() => void retryVoice()}
                className="h-7 rounded-full border-night-line bg-transparent px-3 text-[11px] text-night-ink hover:bg-night-raised"
              >
                <FormattedMessage id="interview.voiceRetry" />
              </Button>
            ) : null}
          </div>

          <div className="mt-4 flex w-full max-w-[860px] flex-col items-center self-start px-2">
            <WordCaption text={caption || intl.formatMessage({ id: "interview.preparing" })} />
            {question.hints.length > 1 ? (
              <div className="flex max-w-full flex-wrap justify-center gap-2">
                {question.hints.slice(1, 4).map((hint) => (
                  <span
                    key={hint}
                    className="rounded-full border border-night-line px-3 py-1 text-xs text-night-muted"
                  >
                    {hint}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        </section>

        {specs.length > 0 ? (
          <aside
            aria-label={intl.formatMessage({ id: "interview.workspace" })}
            className={`absolute inset-y-0 left-0 z-30 flex w-[min(430px,100vw)] flex-col border-r border-line bg-ground p-3 text-ink shadow-2xl transition-transform duration-700 ease-out-expo ${
              workspaceOpen ? "translate-x-0" : "-translate-x-full"
            }`}
          >
            <div className="mb-2 flex items-center justify-between px-1">
              <h2 className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-muted-ink">
                <FormattedMessage id="interview.workspace" />
              </h2>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={intl.formatMessage({ id: "interview.closeWorkspace" })}
                onClick={() => setSearch({ workspace: undefined })}
                className="size-9 rounded-full"
              >
                <X className="size-4" aria-hidden="true" />
              </Button>
            </div>
            <ToolDock
              specs={specs}
              active={activeTool}
              onActive={(toolId) => setSearch({ tool: toolId })}
              loadingLabel={intl.formatMessage({ id: "interview.whiteboardLoading" })}
            />
          </aside>
        ) : null}

        <aside
          aria-label={intl.formatMessage({ id: "interview.transcript" })}
          className={`absolute inset-y-0 right-0 z-20 flex w-[360px] flex-col border-l border-night-line bg-night/95 px-6 pb-36 pt-7 backdrop-blur transition-transform duration-700 ease-out-expo max-lg:inset-x-0 max-lg:top-auto max-lg:h-[52dvh] max-lg:w-auto max-lg:rounded-t-[24px] max-lg:border max-lg:border-night-line max-lg:px-5 max-lg:pb-28 max-lg:pt-5 ${
            desktopDrawerOpen ? "lg:translate-x-0" : "lg:translate-x-full"
          } ${mobileDrawerOpen ? "max-lg:translate-y-0" : "max-lg:translate-y-full"}`}
        >
          <h2 className="mb-4 font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-night-muted">
            <FormattedMessage id="interview.transcript" />
          </h2>
          <TranscriptPane turns={turns} dark />
        </aside>

        <div
          className={`pointer-events-none absolute inset-x-0 z-40 flex justify-center px-5 transition-[padding] duration-700 ease-out-expo ${stagePadding}`}
          style={{ bottom: "calc(88px + env(safe-area-inset-bottom))" }}
        >
          <p className="text-center font-mono text-xs text-night-muted/75">
            {showSlowHint && noQuestionYet ? (
              <button
                type="button"
                onClick={focusTypeInput}
                className="text-salmon underline decoration-salmon/40 underline-offset-4"
              >
                <FormattedMessage id="interview.noSpeechDetected" />
              </button>
            ) : (
              <FormattedMessage id="interview.interruptHint" />
            )}
          </p>
        </div>

        <div
          className={`pointer-events-none absolute inset-x-0 z-40 flex justify-center px-3 transition-[padding] duration-700 ease-out-expo ${stagePadding}`}
          style={{ bottom: "calc(18px + env(safe-area-inset-bottom))" }}
        >
          <div
            role="toolbar"
            aria-label={intl.formatMessage({ id: "interview.controls" })}
            className="pointer-events-auto flex max-w-full items-center gap-1 rounded-full border border-night-line bg-night-dock p-1.5 shadow-[0_18px_44px_rgb(0_0_0/0.42)]"
          >
            <Button
              type="button"
              onClick={() => setSearch({ muted: muted ? undefined : true })}
              aria-pressed={muted}
              aria-label={intl.formatMessage({
                id: muted ? "interview.unmuteMic" : "interview.muteMic",
              })}
              className={`${dockIconButton} ${muted ? "bg-white/10 text-salmon" : ""}`}
            >
              {muted ? (
                <MicOff className="size-5" aria-hidden="true" />
              ) : (
                <Mic className="size-5" aria-hidden="true" />
              )}
            </Button>
            <Button
              type="button"
              onClick={focusTypeInput}
              aria-label={intl.formatMessage({ id: "interview.switchToTyping" })}
              className={`${dockIconButton} ${typing ? "bg-white/10" : ""}`}
            >
              <Keyboard className="size-5" aria-hidden="true" />
            </Button>
            <form
              onSubmit={submitTyped}
              className={`overflow-hidden transition-[width] duration-500 ease-out-expo ${
                typing ? "w-[min(300px,34vw)]" : "w-0"
              }`}
            >
              <Input
                ref={typeInputRef}
                placeholder={intl.formatMessage({ id: "interview.talkOrType" })}
                aria-label={intl.formatMessage({ id: "interview.talkOrType" })}
                autoComplete="off"
                className="h-12 border-0 bg-transparent px-3 text-[15px] text-night-ink shadow-none placeholder:text-night-muted focus-visible:ring-0"
              />
            </form>
            <Button
              type="button"
              onClick={() => setSearch({ drawer: !drawerVisible })}
              aria-pressed={drawerVisible}
              aria-label={intl.formatMessage({ id: "interview.transcript" })}
              className={`${dockIconButton} ${drawerVisible ? "bg-white/10" : ""} ${
                typing ? "max-sm:hidden" : ""
              }`}
            >
              <List className="size-5" aria-hidden="true" />
            </Button>
            {specs.length > 0 ? (
              <Button
                type="button"
                onClick={() => setSearch({ workspace: workspaceOpen ? undefined : true })}
                aria-pressed={workspaceOpen}
                aria-label={intl.formatMessage({ id: "interview.workspace" })}
                className={`${dockIconButton} ${workspaceOpen ? "bg-white/10" : ""} ${
                  typing ? "max-sm:hidden" : ""
                }`}
              >
                <PanelLeft className="size-5" aria-hidden="true" />
              </Button>
            ) : null}
            <Button
              type="button"
              onClick={() => setConfirmEndOpen(true)}
              aria-label={intl.formatMessage({ id: "interview.endInterview" })}
              className="h-12 rounded-full bg-salmon px-3 text-sm font-medium text-white shadow-none transition-all duration-300 hover:bg-salmon-text active:scale-[0.96] sm:px-5"
            >
              <span className="hidden sm:inline">
                <FormattedMessage id="interview.endInterview" />
              </span>
              <X className="size-5 sm:hidden" aria-hidden="true" />
            </Button>
          </div>
        </div>
      </main>

      {/* end-early confirm (p3-19) */}
      <Dialog open={confirmEndOpen} onOpenChange={setConfirmEndOpen}>
        <DialogContent className="bg-surface text-ink">
          <DialogTitle>
            <FormattedMessage id="interview.endConfirmTitle" />
          </DialogTitle>
          <DialogDescription>
            <FormattedMessage id="interview.endConfirmBody" />
          </DialogDescription>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => setConfirmEndOpen(false)}
              className="h-11 rounded-full"
            >
              <FormattedMessage id="interview.stay" />
            </Button>
            <Button
              onClick={() => {
                setConfirmEndOpen(false);
                goFinish();
              }}
              className="h-11 rounded-full bg-ink text-ground hover:bg-salmon"
            >
              <FormattedMessage id="interview.endEarly" />
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* back-guard confirm (p3-25) */}
      <Dialog
        open={blocker.status === "blocked"}
        onOpenChange={(open) => {
          if (!open && blocker.status === "blocked") blocker.reset();
        }}
      >
        <DialogContent className="bg-surface text-ink">
          <DialogTitle>
            <FormattedMessage id="interview.leaveTitle" />
          </DialogTitle>
          <DialogDescription>
            <FormattedMessage id="interview.leaveBody" />
          </DialogDescription>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => blocker.status === "blocked" && blocker.reset()}
              className="h-11 rounded-full"
            >
              <FormattedMessage id="interview.stay" />
            </Button>
            <Button
              onClick={() => blocker.status === "blocked" && blocker.proceed()}
              className="h-11 rounded-full bg-ink text-ground hover:bg-salmon"
            >
              <FormattedMessage id="interview.leave" />
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
