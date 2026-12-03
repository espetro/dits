import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useLocaleNav, withLocale } from "../../lib/locale-href";
import { FormattedMessage, useIntl } from "react-intl";
import * as React from "react";
import { useStore } from "@nanostores/react";
import { useHydrated, useSsrStore } from "../../lib/ssr";
import { useQuery } from "@tanstack/react-query";
import { $draft, $interviewLanguage } from "../../stores/session";
import { $micDeviceId } from "../../stores/devices";
import { createSession, listSessions, uploadDocuments } from "../../lib/api";
import { MicSelector } from "../../components/mic-selector";
import { Button } from "../../components/vendor/button";
import { Textarea } from "../../components/vendor/textarea";
import { RadioGroup } from "../../components/vendor/radio-group";
import { RadioPill, RadioPills } from "../../components/radio-pills";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/vendor/select";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../../components/vendor/collapsible";
import { Alert, AlertDescription } from "../../components/vendor/alert";
import {
  $providerProfile,
  $brainKind,
  $serverAcp,
  $serverDriven,
  $serverReachable,
  defaultProviderProfile,
  ensureRuntimeProbe,
  probeServer,
} from "../../lib/runtime";
import type { BrainKind } from "../../lib/runtime";
import { openSettings } from "../../components/settings-nav";
import { createClientSession, listClientSessions } from "../../lib/opfs-store";
import { useMountEffect } from "../../lib/use-mount-effect";
import { resetClientSession } from "../../lib/agent/session-store";
import { toast } from "sonner";
import { ArrowRight, ChevronDown } from "lucide-react";
import { ScenarioCard } from "../../components/scenario-card";
import type { Scenario } from "../../components/scenario-card";
import { FramedCard } from "../../components/framed-card";
import { intlFor } from "../../locales/i18n";
import { errorDetail } from "../../lib/errors";
import { DEFAULT_SESSION_TOOLS, DOCUMENT_CAPS } from "@di/shared";
import { SSR_SERVER_DRIVEN } from "../../lib/public-site";

// Pre-upload mirror of the server-enforced caps (rag/ingest.ts); the
// operator can raise the server side via documents.max_* config keys.
const MAX_FILES = DOCUMENT_CAPS.maxFiles;
const MAX_TOTAL_BYTES = DOCUMENT_CAPS.maxTotalBytes;
const ACCEPTED = [".pdf", ".md", ".markdown", ".txt", ".docx"];

interface SetupSearch {
  persona?: string;
  tone?: string;
  len?: number;
}

export const Route = createFileRoute("/{-$locale}/setup")({
  validateSearch: (search: Record<string, unknown>): SetupSearch => ({
    persona: typeof search.persona === "string" ? search.persona : undefined,
    tone: typeof search.tone === "string" ? search.tone : undefined,
    len:
      typeof search.len === "number" && Number.isFinite(search.len)
        ? Math.floor(search.len)
        : typeof search.len === "string" && Number(search.len) > 0
          ? Math.floor(Number(search.len))
          : undefined,
  }),
  head: ({ params }) => ({
    meta: [{ title: intlFor(params.locale ?? "en").formatMessage({ id: "meta.title.setup" }) }],
  }),
  component: Setup,
});

const SCENARIOS: Scenario[] = [
  {
    id: "job",
    promptKey: "setup.scenario.job.prompt",
    goalCount: 3,
    tools: { editor: "" },
  },
  {
    id: "exam",
    promptKey: "setup.scenario.exam.prompt",
    goalCount: 3,
    tools: { editor: "" },
  },
  {
    id: "language",
    promptKey: "setup.scenario.language.prompt",
    goalCount: 3,
    tools: { editor: "" },
  },
  {
    id: "sales",
    promptKey: "setup.scenario.sales.prompt",
    goalCount: 3,
    tools: { editor: "" },
  },
  {
    id: "negotiation",
    promptKey: "setup.scenario.negotiation.prompt",
    goalCount: 3,
    tools: { editor: "" },
  },
  {
    id: "custom",
    // custom keeps whatever the candidate typed — the textarea drives it
    goalCount: 0,
    tools: { ...DEFAULT_SESSION_TOOLS },
  },
];

const DURATIONS = [10, 20, 30, 45, 60];
const TONES = ["friendly", "neutral", "challenging"];
const CONTRACT_TONES: Record<string, "warm" | "direct" | "adversarial"> = {
  friendly: "warm",
  neutral: "direct",
  challenging: "adversarial",
};
const LEGACY_TONES: Record<string, string> = {
  warm: "friendly",
  direct: "neutral",
  adversarial: "challenging",
};
const DIFFICULTIES = ["easy", "medium", "hard"];
const LANGUAGES = ["en", "es", "fr", "de", "it", "pt-br", "ja", "ko", "zh-cn", "ar"];

const fieldHeadingClass =
  "font-mono text-[11px] uppercase tracking-[0.14em] font-medium text-muted-ink";

function Setup() {
  const { locale } = useLocaleNav();
  const intl = useIntl();
  const urlState = Route.useSearch();
  const scenarioPrompt = (scenario?: Scenario) =>
    scenario?.promptKey ? intl.formatMessage({ id: scenario.promptKey }) : "";
  const draft = useStore($draft);
  const micDeviceId = useSsrStore($micDeviceId, "");
  const hydrated = useHydrated();
  const serverDriven = useSsrStore($serverDriven, SSR_SERVER_DRIVEN);
  const clientOnly = !serverDriven;
  const profile = useSsrStore($providerProfile, defaultProviderProfile());
  // coach unlock gate (p1): available once any session reached `reported`.
  // Wait for hydration: before it clientOnly still reflects the SSR default,
  // and a static client-only load must never fire the server list call.
  const { data: hasReport } = useQuery({
    queryKey: ["has-report", serverDriven],
    queryFn: async () =>
      (clientOnly ? await listClientSessions() : await listSessions()).some(
        (s) => s.status === "reported" || ("has_report" in s && s.has_report === true),
      ),
    enabled: hydrated,
  });
  React.useEffect(() => {
    ensureRuntimeProbe();
    // A stale persisted "reachable" value would skip the probe and send the
    // session POST at a static host (405, dead button). Re-probe on mount
    // whenever reachability is not freshly confirmed this session.
    if ($serverReachable.get() !== false) void probeServer();
  }, []);
  const navigate = useNavigate();

  useMountEffect(function applySetupSearchParams() {
    const tone = urlState.tone ? LEGACY_TONES[urlState.tone] : undefined;
    const len = urlState.len && DURATIONS.includes(urlState.len) ? urlState.len : undefined;
    if (!tone && !len) return;
    const current = $draft.get();
    $draft.set({
      ...current,
      tone: tone ?? current.tone,
      durationMin: len ?? current.durationMin,
    });
  });

  const syncSetupSearch = (patch: { persona?: string | null; tone?: string; len?: number }) => {
    const persona =
      patch.persona === null
        ? undefined
        : (patch.persona ??
          (selectedId && SCENARIOS.some((scenario) => scenario.id === selectedId)
            ? selectedId
            : undefined));
    const tone = CONTRACT_TONES[patch.tone ?? draft.tone] ?? patch.tone ?? draft.tone;
    const len = patch.len ?? draft.durationMin;
    const params = new URLSearchParams();
    if (persona) params.set("persona", persona);
    if (tone) params.set("tone", tone);
    if (len) params.set("len", String(len));
    navigate({
      href: `${withLocale(locale, "/setup")}?${params.toString()}`,
      replace: true,
    });
  };

  const [files, setFiles] = React.useState<File[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string>(
    urlState.persona && SCENARIOS.some((scenario) => scenario.id === urlState.persona)
      ? urlState.persona
      : draft.prompt.trim()
        ? "custom"
        : "job",
  );
  const [advancedOpen, setAdvancedOpen] = React.useState(false);
  const fileInput = React.useRef<HTMLInputElement>(null);
  // Brain pick: "provider" (the built-in llm pipeline) or "acp" (the
  // server's ACP agent subprocess). The ACP option needs a server that
  // actually holds an agent, so it is disabled without one. The useState
  // initializer runs during the SSR/hydration pass, when useSsrStore still
  // reports the ssr default (false), so it cannot read the persisted pick —
  // the effect below syncs the real value once after hydration. Without it
  // the picker silently resets to "provider" and start() persists that over
  // the user's stored choice.
  const serverHasAcp = useSsrStore($serverAcp, false) === true;
  const [brain, setBrain] = React.useState<BrainKind>("provider");
  const brainSynced = React.useRef(false);
  React.useEffect(() => {
    if (brainSynced.current || !hydrated) return;
    brainSynced.current = true;
    if (serverHasAcp) setBrain($brainKind.get());
  }, [hydrated, serverHasAcp]);

  const languageNames = React.useMemo(
    function makeLanguageNames() {
      return new Intl.DisplayNames([intl.locale], { type: "language" });
    },
    [intl.locale],
  );

  function addFiles(incoming: FileList | null) {
    if (!incoming?.length) return;
    setError(null);
    const accepted: File[] = [];
    for (const f of incoming) {
      const ext = `.${f.name.split(".").pop()?.toLowerCase()}`;
      if (!ACCEPTED.includes(ext)) {
        setError(intl.formatMessage({ id: "setup.filesBadType" }, { name: f.name }));
        continue;
      }
      accepted.push(f);
    }
    setFiles((prev) => {
      const next = [...prev, ...accepted];
      if (next.length > MAX_FILES) {
        setError(intl.formatMessage({ id: "setup.filesTooMany" }, { max: MAX_FILES }));
        return next.slice(0, MAX_FILES);
      }
      if (next.reduce((n, f) => n + f.size, 0) > MAX_TOTAL_BYTES) {
        setError(intl.formatMessage({ id: "setup.filesTooBig" }));
        return prev;
      }
      return next;
    });
  }

  async function start(validate: boolean, scenario?: Scenario) {
    // guard tied to the runtime FSM: custom/in-browser sessions run the
    // agent loop client-side, which is impossible without an LLM endpoint
    // Read the atoms inside the submit path too: useSsrStore deliberately
    // masks persisted values until hydration, while a fast first click must
    // already follow the real static/client-only runtime.
    const runtimeClientOnly = !$serverDriven.get();
    const runtimeProfile = $providerProfile.get();
    if (runtimeClientOnly && !runtimeProfile?.llm) {
      toast.error(intl.formatMessage({ id: "setup.needsProviderToast" }), {
        description: intl.formatMessage({ id: "setup.needsProvider" }),
      });
      openSettings("voice");
      return;
    }
    setBusy(true);
    setError(null);
    const picked = scenario ?? SCENARIOS.find((item) => item.id === selectedId);
    if (picked) setSelectedId(picked.id);
    const tools = picked?.tools ?? DEFAULT_SESSION_TOOLS;
    const prompt = buildBriefWith(picked);
    const contractTone = CONTRACT_TONES[draft.tone] ?? "warm";
    try {
      const title =
        (picked && picked.id !== "custom"
          ? intl.formatMessage({ id: `setup.preset.${picked.id}` })
          : draft.title) || intl.formatMessage({ id: "setup.defaultTitle" });
      if (runtimeClientOnly) {
        resetClientSession();
        const session = await createClientSession({
          title,
          mode: draft.mode,
          duration_min: draft.durationMin,
          tools,
          prompt: prompt || undefined,
          persona: picked?.id,
          tone: contractTone,
        });
        // no ingestion pipeline client-side: say so rather than dropping silently.
        if (files.length > 0) {
          toast.error(intl.formatMessage({ id: "setup.filesServerOnly" }));
        }
        clearTransientDraft();
        navigate({
          href: withLocale(
            locale,
            validate ? `/validate/${session.id}` : `/check?session=${session.id}`,
          ),
        });
        return;
      }
      const session = await createSession({
        title,
        mode: draft.mode,
        duration_min: draft.durationMin,
        tools,
        prompt: prompt || undefined,
        persona: picked?.id,
        tone: contractTone,
      });
      // the brain pick rides with the session: the interview route reads it
      $brainKind.set(brain);
      if (files.length > 0) {
        try {
          await uploadDocuments(session.id, files);
        } catch (err) {
          // ingestion failure must not block starting the interview
          setError(errorDetail(intl, err));
        }
      }
      clearTransientDraft();
      navigate({
        href: withLocale(
          locale,
          validate ? `/validate/${session.id}` : `/check?session=${session.id}`,
        ),
      });
    } catch (err) {
      // a dead/unexpected server surface (405 from a static host, network
      // error, 5xx) must never silently swallow the click: tell the user,
      // refresh reachability so the next attempt uses the client runtime.
      const probed = await probeServer();
      if (!probed) {
        toast.error(intl.formatMessage({ id: "setup.startFailedToast" }), {
          description: intl.formatMessage({ id: "setup.needsProvider" }),
        });
      } else {
        setError(errorDetail(intl, err));
      }
    } finally {
      setBusy(false);
    }
  }

  function clearTransientDraft() {
    const current = $draft.get();
    $draft.set({ ...current, title: "", prompt: "" });
  }

  /**
   * The scenario owns the interviewer instructions; the textarea is optional
   * candidate context. Custom is the one mode where the textarea is the brief.
   */
  function buildBriefWith(scenario?: Scenario): string {
    const context = draft.prompt.trim();
    const preset = scenarioPrompt(scenario).trim();
    const base =
      scenario?.id === "custom"
        ? context
        : [preset, context ? `candidate context:\n${context}` : null].filter(Boolean).join("\n\n");
    const tone = CONTRACT_TONES[draft.tone] ?? "warm";
    const knobs = [
      tone !== "warm" ? `tone: ${tone}` : null,
      draft.difficulty !== "medium" ? `difficulty: ${draft.difficulty}` : null,
      draft.language !== "en" ? `language: ${draft.language}` : null,
    ]
      .filter(Boolean)
      .join(", ");
    return [base.trim(), knobs].filter(Boolean).join("\n\n");
  }

  const selectedIndex = Math.max(
    0,
    SCENARIOS.findIndex((scenario) => scenario.id === selectedId),
  );
  const selectedScenario = SCENARIOS[selectedIndex] ?? SCENARIOS[0]!;
  const summaryKey = `${selectedScenario.id}-${draft.tone}-${draft.durationMin}`;

  return (
    <div className="ambient grain min-h-[calc(100dvh-4rem)] bg-ground text-ink">
      <main className="mx-auto w-full max-w-7xl px-5 pb-20 pt-10 md:px-10 md:pt-14">
        <div className="rise-in flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className={fieldHeadingClass}>
              <FormattedMessage id="setup.eyebrow" />
            </p>
            <h1 className="mt-3 max-w-2xl font-body text-5xl font-medium tracking-[-0.045em] text-balance md:text-6xl">
              <FormattedMessage id="setup.heading" />
            </h1>
          </div>
          <p className="mb-2 font-mono text-xs uppercase tracking-[0.14em] text-muted-ink">
            <FormattedMessage id="setup.stepOf" />
          </p>
        </div>

        {clientOnly && !profile?.llm && (
          <section className="rise-in mt-8 rounded-[14px] border border-line bg-surface p-4">
            <p className="text-sm text-muted-ink">
              <FormattedMessage id="setup.needsProvider" />
            </p>
            <Button
              variant="ghost"
              onClick={() => openSettings("voice")}
              className="mt-3 h-auto min-h-11 rounded-xl bg-elevated px-4 py-2 font-body text-sm font-medium text-ink transition-fluid hover:bg-line/60"
            >
              <FormattedMessage id="setup.openProviderSettings" />
            </Button>
          </section>
        )}

        <div className="mt-10 grid gap-10 lg:grid-cols-[1.05fr_0.95fr] lg:items-start xl:gap-14">
          <section aria-labelledby="setup-scenario-heading" className="min-w-0">
            <h2 id="setup-scenario-heading" className="sr-only">
              <FormattedMessage id="setup.pickScenario" />
            </h2>
            <RadioGroup
              value={selectedId}
              onValueChange={(value) => {
                setSelectedId(value);
                syncSetupSearch({ persona: value });
              }}
              aria-labelledby="setup-scenario-heading"
              className="scenario-list relative block"
            >
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 z-0 rounded-[18px] bg-elevated transition-transform duration-500 ease-out-expo"
                style={{
                  height: "var(--scenario-row-h)",
                  transform: `translateY(calc(${selectedIndex} * var(--scenario-row-h)))`,
                }}
              />
              {SCENARIOS.map((scenario, index) => (
                <ScenarioCard key={scenario.id} scenario={scenario} index={index} />
              ))}
            </RadioGroup>
          </section>

          <div className="min-w-0 lg:sticky lg:top-24">
            <FramedCard className="rise-in p-5 md:p-7" compact={false}>
              <section aria-labelledby="setup-tone-label">
                <h2 id="setup-tone-label" className={fieldHeadingClass}>
                  <FormattedMessage id="setup.manner" />
                </h2>
                <RadioPills
                  value={draft.tone}
                  onValueChange={(value) => {
                    $draft.set({ ...draft, tone: value });
                    syncSetupSearch({ tone: value });
                  }}
                  aria-labelledby="setup-tone-label"
                  className="mt-3 grid grid-cols-3 gap-1 rounded-full bg-elevated p-1"
                >
                  {TONES.map((tone) => (
                    <RadioPill
                      key={tone}
                      value={tone}
                      className="min-h-10 flex-1 justify-center rounded-full bg-transparent px-3 py-2 text-center ring-0 transition-colors has-[[data-state=checked]]:bg-surface has-[[data-state=checked]]:text-ink has-[[data-state=checked]]:shadow-sm sm:min-h-10"
                    >
                      <FormattedMessage id={`setup.tone.${tone}`} />
                    </RadioPill>
                  ))}
                </RadioPills>
              </section>

              <section aria-labelledby="setup-duration-label" className="mt-7">
                <h2 id="setup-duration-label" className={fieldHeadingClass}>
                  <FormattedMessage id="setup.duration" />
                </h2>
                <RadioPills
                  value={String(draft.durationMin)}
                  onValueChange={(value) => {
                    const durationMin = Number(value);
                    $draft.set({ ...draft, durationMin });
                    syncSetupSearch({ len: durationMin });
                  }}
                  aria-labelledby="setup-duration-label"
                  className="mt-3 flex gap-1 rounded-full bg-elevated p-1"
                >
                  {DURATIONS.map((duration) => (
                    <RadioPill
                      key={duration}
                      value={String(duration)}
                      className="min-h-10 flex-1 justify-center rounded-full bg-transparent px-2 py-2 text-center ring-0 transition-colors has-[[data-state=checked]]:bg-surface has-[[data-state=checked]]:text-ink has-[[data-state=checked]]:shadow-sm sm:min-h-10"
                    >
                      {duration}
                    </RadioPill>
                  ))}
                </RadioPills>
              </section>

              <section aria-labelledby="setup-prompt-label" className="mt-7">
                <h2 id="setup-prompt-label" className={fieldHeadingClass}>
                  <FormattedMessage id="setup.context" />{" "}
                  <span className="normal-case tracking-normal text-muted-ink/80">
                    <FormattedMessage id="setup.optional" />
                  </span>
                </h2>
                <Textarea
                  value={draft.prompt}
                  onChange={(event) => $draft.set({ ...draft, prompt: event.target.value })}
                  placeholder={intl.formatMessage({ id: "setup.promptPlaceholder" })}
                  rows={4}
                  aria-labelledby="setup-prompt-label"
                  className="mt-3 min-h-24 resize-none rounded-2xl border border-dashed border-line bg-transparent p-4 text-sm leading-relaxed text-ink shadow-none outline-none transition-colors placeholder:text-muted-ink/70 focus-visible:border-salmon focus-visible:ring-0"
                />
              </section>

              <p
                key={summaryKey}
                aria-live="polite"
                className="mt-7 min-h-20 text-xl font-light leading-snug tracking-[-0.02em] text-ink"
              >
                <FormattedMessage
                  id="setup.summary"
                  values={{
                    who: intl.formatMessage({ id: `setup.who.${selectedScenario.id}` }),
                    tone: intl.formatMessage({ id: `setup.tone.${draft.tone}` }),
                    len: intl.formatMessage({ id: "setup.minutes" }, { n: draft.durationMin }),
                    whoTag: (chunks: React.ReactNode) => (
                      <span className="summary-token font-medium text-salmon-text">{chunks}</span>
                    ),
                    toneTag: (chunks: React.ReactNode) => (
                      <span className="summary-token font-medium text-salmon-text">{chunks}</span>
                    ),
                    lenTag: (chunks: React.ReactNode) => (
                      <span className="summary-token font-medium text-salmon-text">{chunks}</span>
                    ),
                  }}
                />
              </p>

              {error && (
                <Alert
                  ref={(node) => node?.focus()}
                  tabIndex={-1}
                  variant="destructive"
                  className="mt-4 border-0 bg-salmon-wash ring-1 ring-salmon/30"
                >
                  <AlertDescription className="text-salmon-text">{error}</AlertDescription>
                </Alert>
              )}

              <Button
                type="button"
                disabled={busy}
                onClick={() => void start(false)}
                className="mt-5 h-12 w-full rounded-full bg-ink px-6 text-base font-medium text-ground shadow-none transition-all duration-300 hover:bg-soft active:scale-[0.98]"
              >
                <FormattedMessage id="setup.continue" />
                <ArrowRight className="size-4" aria-hidden="true" />
              </Button>
            </FramedCard>

            {/* advanced options: every default is pre-picked — the main path is zero-knob */}
            <Collapsible
              open={advancedOpen}
              onOpenChange={setAdvancedOpen}
              className="rise-in mt-8"
              style={{ "--rise-delay": "120ms" } as React.CSSProperties}
            >
              <CollapsibleTrigger className="flex min-h-11 items-center gap-2 font-mono text-[11px] uppercase tracking-[0.14em] font-medium text-muted-ink transition-fluid hover:text-ink">
                <ChevronDown
                  className={`size-4 transition-transform duration-300 ${advancedOpen ? "rotate-180" : ""}`}
                  aria-hidden="true"
                />
                <FormattedMessage id="setup.advanced" />
              </CollapsibleTrigger>

              <CollapsibleContent className="mt-4 flex flex-col gap-8 rounded-[14px] border border-line bg-surface p-5">
                <div className="grid gap-6 md:grid-cols-3">
                  <div>
                    <h3 id="setup-mode-label" className={fieldHeadingClass}>
                      <FormattedMessage id="setup.mode" />
                    </h3>
                    <RadioPills
                      value={draft.mode}
                      onValueChange={(value) =>
                        $draft.set({ ...draft, mode: value as "interview" | "coach" })
                      }
                      aria-labelledby="setup-mode-label"
                    >
                      <RadioPill value="interview">
                        <FormattedMessage id="setup.mode.interview" />
                      </RadioPill>
                      <RadioPill value="coach" disabled={!hasReport}>
                        <FormattedMessage id="setup.mode.coach" />
                        {!hasReport && (
                          <span className="text-[10px] uppercase tracking-wide opacity-60">
                            · <FormattedMessage id="setup.coachHint" />
                          </span>
                        )}
                      </RadioPill>
                    </RadioPills>
                  </div>
                  <div>
                    <h3 id="setup-brain-label" className={fieldHeadingClass}>
                      <FormattedMessage id="setup.brainHeading" />
                    </h3>
                    <RadioPills
                      value={brain}
                      onValueChange={(value) => setBrain(value as BrainKind)}
                      aria-labelledby="setup-brain-label"
                    >
                      <RadioPill value="provider">
                        <FormattedMessage id="setup.brain.provider" />
                      </RadioPill>
                      <RadioPill value="acp" disabled={!serverHasAcp}>
                        <FormattedMessage id="setup.brain.acp" />
                        {!serverHasAcp && (
                          <span className="text-[10px] uppercase tracking-wide opacity-60">
                            · <FormattedMessage id="setup.brain.acpHint" />
                          </span>
                        )}
                      </RadioPill>
                    </RadioPills>
                  </div>
                  <div>
                    <h3 id="setup-difficulty-label" className={fieldHeadingClass}>
                      <FormattedMessage id="setup.difficulty" />
                    </h3>
                    <RadioPills
                      value={draft.difficulty}
                      onValueChange={(value) => $draft.set({ ...draft, difficulty: value })}
                      aria-labelledby="setup-difficulty-label"
                    >
                      {DIFFICULTIES.map((difficulty) => (
                        <RadioPill key={difficulty} value={difficulty}>
                          <FormattedMessage id={`setup.difficulty.${difficulty}`} />
                        </RadioPill>
                      ))}
                    </RadioPills>
                  </div>
                  <div>
                    <h3 id="setup-language-label" className={fieldHeadingClass}>
                      <FormattedMessage id="setup.language" />
                    </h3>
                    <Select
                      value={draft.language}
                      onValueChange={(value) => {
                        $draft.set({ ...draft, language: value });
                        $interviewLanguage.set(value);
                      }}
                    >
                      <SelectTrigger
                        aria-labelledby="setup-language-label"
                        className="mt-3 min-h-11 w-full rounded-xl border-line bg-surface px-4 text-sm text-ink shadow-none transition-colors focus-visible:ring-2 focus-visible:ring-salmon/40"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {LANGUAGES.map((language) => (
                          <SelectItem key={language} value={language}>
                            {languageNames.of(language) ?? language}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div>
                  <h3 className={fieldHeadingClass}>
                    <FormattedMessage id="setup.files" />{" "}
                    <span className="normal-case tracking-normal text-muted-ink/80">
                      · <FormattedMessage id="setup.filesHint" />
                    </span>
                  </h3>
                  <input
                    ref={fileInput}
                    type="file"
                    multiple
                    accept={ACCEPTED.join(",")}
                    className="hidden"
                    onChange={(event) => {
                      addFiles(event.target.files);
                      event.target.value = "";
                    }}
                  />
                  {clientOnly ? (
                    <div className="mt-3 rounded-2xl border border-dashed border-line bg-elevated/50 p-6 text-center text-sm text-muted-ink">
                      <FormattedMessage id="setup.filesServerOnly" />
                    </div>
                  ) : (
                    <div
                      role="button"
                      tabIndex={0}
                      aria-label={intl.formatMessage({ id: "setup.dropHint" })}
                      onClick={() => fileInput.current?.click()}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          fileInput.current?.click();
                        }
                      }}
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={(event) => {
                        event.preventDefault();
                        addFiles(event.dataTransfer.files);
                      }}
                      className="mt-3 cursor-pointer rounded-2xl border border-dashed border-line bg-elevated/40 p-6 text-center text-sm text-muted-ink transition-fluid hover:border-salmon/50 hover:text-ink"
                    >
                      <FormattedMessage id="setup.dropHint" />
                    </div>
                  )}
                  {files.length > 0 && (
                    <ul className="mt-3 space-y-1.5">
                      {files.map((file, index) => (
                        <li
                          key={`${file.name}-${index}`}
                          className="flex min-w-0 items-center justify-between gap-2 rounded-full bg-elevated px-4 py-2 text-sm"
                        >
                          <span className="truncate text-ink">{file.name}</span>
                          <span className="ml-3 flex shrink-0 items-center gap-3 text-xs text-muted-ink">
                            {Math.round(file.size / 1024)} kb
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={intl.formatMessage(
                                { id: "setup.fileRemove" },
                                { name: file.name },
                              )}
                              onClick={() =>
                                setFiles((previous) => previous.filter((_, j) => j !== index))
                              }
                              className="text-muted-ink transition-fluid hover:bg-transparent hover:text-salmon-text"
                            >
                              ×
                            </Button>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <h3 className={fieldHeadingClass}>
                    <FormattedMessage id="setup.mic" />
                  </h3>
                  <div className="mt-3" data-testid="mic-check">
                    <MicSelector value={micDeviceId} onValueChange={(id) => $micDeviceId.set(id)} />
                  </div>
                </div>

                {/* the validate step stays reachable, opt-in only (p3) */}
                <Button
                  variant="link"
                  onClick={() => void start(true)}
                  disabled={busy}
                  className="h-auto min-h-11 self-start px-0 font-body text-sm font-normal text-muted-ink underline decoration-line underline-offset-4 transition-fluid hover:text-salmon-text hover:no-underline disabled:cursor-not-allowed disabled:opacity-70"
                >
                  <FormattedMessage id="setup.startWithPlan" />
                </Button>
              </CollapsibleContent>
            </Collapsible>
          </div>
        </div>
      </main>
    </div>
  );
}
