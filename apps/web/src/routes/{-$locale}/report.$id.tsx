import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useLocale, withLocale } from "../../lib/locale-href";
import { FormattedMessage, useIntl } from "react-intl";
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { useHydrated, useSsrStore } from "../../lib/ssr";
import { getSession, getTurns, requestReport } from "../../lib/api";
import type { ReportDto } from "../../lib/api";
import { $serverDriven } from "../../lib/runtime";
import { SSR_SERVER_DRIVEN } from "../../lib/public-site";
import { ensureClientReport } from "../../lib/report";
import { getClientSession, getClientTurns } from "../../lib/opfs-store";
import { $draft } from "../../stores/session";
import { Button } from "../../components/vendor/button";
import { Badge } from "../../components/vendor/badge";
import { toast } from "sonner";

interface ReportSearch {
  moment?: number;
  t?: number;
}

function positiveNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value === "string" && Number(value) > 0) return Number(value);
  return undefined;
}

export const Route = createFileRoute("/{-$locale}/report/$id")({
  validateSearch: (search: Record<string, unknown>): ReportSearch => ({
    moment: positiveNumber(search.moment) ? Math.floor(positiveNumber(search.moment)!) : undefined,
    t: positiveNumber(search.t),
  }),
  component: Report,
});

function formatClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

const VERDICT_TONE: Record<string, string> = {
  worked: "bg-sage/15 text-sage",
  improve: "bg-butter/20 text-[#9a7d1a]",
  drop: "bg-persimmon-soft text-persimmon-deep",
};

function Report() {
  const intl = useIntl();
  const { id } = Route.useParams();
  const locale = useLocale();
  const hydrated = useHydrated();
  const serverDriven = useSsrStore($serverDriven, SSR_SERVER_DRIVEN);
  const clientOnly = !serverDriven;
  const { data: serverSession } = useQuery({
    queryKey: ["session", id],
    queryFn: () => getSession(id),
    enabled: hydrated && !clientOnly,
  });
  const { data: clientSession } = useQuery({
    queryKey: ["client-session", id],
    queryFn: () => getClientSession(id),
    enabled: hydrated && clientOnly,
  });
  const session = clientOnly ? clientSession : serverSession;
  const navigate = useNavigate();
  const { moment: activeMoment, t: searchTime } = Route.useSearch();
  const {
    data: report,
    isLoading,
    isError,
    refetch,
  } = useQuery<ReportDto>({
    queryKey: ["report", id, clientOnly],
    queryFn: () => (clientOnly ? ensureClientReport(id) : requestReport(id)),
    enabled: hydrated,
    retry: 2,
    retryDelay: 1500,
  });
  const { data: turns = [] } = useQuery({
    queryKey: ["report-turns", id, clientOnly],
    queryFn: () => (clientOnly ? getClientTurns(id) : getTurns(id)),
    enabled: hydrated,
    retry: false,
  });
  const [slowLoad, setSlowLoad] = React.useState(false);
  // toast on failure/timeout, alongside the inline failure state + retry
  React.useEffect(() => {
    if (!isError) return;
    toast.error(intl.formatMessage({ id: "report.failed" }), {
      description: intl.formatMessage({ id: "report.failedBody" }),
    });
  }, [isError, intl]);
  React.useEffect(() => {
    if (!isLoading) {
      setSlowLoad(false);
      return;
    }
    const t = setTimeout(() => setSlowLoad(true), 15_000);
    return () => clearTimeout(t);
  }, [isLoading]);

  function startCoach() {
    // weakest competency seeds the coach prompt; the session itself is a
    // normal coach-mode session the user confirms on /setup.
    const weakest = report?.competencies.slice().sort((a, b) => a.score - b.score)[0];
    $draft.set({
      ...$draft.get(),
      mode: "coach",
      prompt: intl.formatMessage(
        { id: "report.coachSeed" },
        { name: weakest?.name ?? intl.formatMessage({ id: "report.weakestFallback" }) },
      ),
      title: "",
    });
    navigate({ href: withLocale(locale, "/setup") });
  }

  if (isLoading) {
    return (
      <div className="ambient grain flex min-h-[100dvh] items-center justify-center bg-cream">
        <div className="text-center">
          <div
            className="orb-live mx-auto h-10 w-10 rounded-full bg-gradient-to-br from-persimmon to-persimmon-deep"
            aria-hidden="true"
          />
          <p className="rise-in mt-6 font-display text-lg text-espresso-soft">
            <FormattedMessage id="report.scoring" />
          </p>
          {slowLoad ? (
            <p className="mt-2 text-sm text-espresso-soft">
              <FormattedMessage id="report.scoringSlow" />
            </p>
          ) : null}
        </div>
      </div>
    );
  }

  if (isError || !report) {
    return (
      <div className="ambient grain flex min-h-[100dvh] items-center justify-center bg-cream px-4 py-16 lg:py-32">
        <main className="rise-in w-full max-w-md text-center">
          <p className="text-[10px] uppercase tracking-[0.2em] font-medium text-espresso-soft">
            <FormattedMessage id="report.noReportYet" />
          </p>
          <h1 className="mt-3 font-display text-2xl font-extrabold tracking-tight">
            <FormattedMessage id="report.failed" />
          </h1>
          <p className="mt-3 text-sm text-espresso-soft">
            <FormattedMessage id="report.failedBody" />
          </p>
          <div className="mt-8 flex flex-col items-center gap-3">
            <Button
              variant="outline"
              onClick={() => void refetch()}
              className="rounded-full bg-white px-6 py-3 h-auto ring-hairline duration-500 ease-[cubic-bezier(0.32,0.72,0,1)] hover:ring-persimmon/50 active:scale-[0.97]"
            >
              <FormattedMessage id="report.tryAgain" />
            </Button>
            <Link
              to={withLocale(locale, `/finish/${id}`)}
              className="text-sm text-espresso-soft underline decoration-hairline underline-offset-4 transition-fluid hover:text-persimmon"
            >
              <FormattedMessage id="report.backToTranscript" />
            </Link>
          </div>
        </main>
      </div>
    );
  }

  const moments = report.competencies.flatMap((competency) =>
    competency.evidence.map((evidence) => ({ competency, evidence })),
  );
  const turnsBySeq = new Map(turns.map((turn) => [turn.seq, turn]));
  const lastTimedEnd = Math.max(0, ...turns.map((turn) => turn.ended_ms ?? turn.started_ms ?? 0));
  const sessionDurationActual =
    session && "duration_actual_s" in session ? session.duration_actual_s : undefined;
  const totalMs =
    lastTimedEnd ||
    (typeof sessionDurationActual === "number"
      ? sessionDurationActual * 1000
      : (session?.duration_min ?? 1) * 60_000);
  const timedMoments = moments.map((moment, index) => {
    const turn = turnsBySeq.get(moment.evidence.turn_seq);
    const timeMs = typeof turn?.started_ms === "number" ? turn.started_ms : undefined;
    const fallbackPosition = moments.length <= 1 ? 0.5 : index / (moments.length - 1);
    return {
      ...moment,
      timeMs,
      position:
        timeMs !== undefined && totalMs > 0
          ? Math.min(0.98, Math.max(0.02, timeMs / totalMs))
          : fallbackPosition,
    };
  });
  const timedCandidates = timedMoments.filter((moment) => moment.timeMs !== undefined);
  const seekIndex =
    typeof searchTime === "number" && timedCandidates.length > 0
      ? timedMoments.indexOf(
          timedCandidates.reduce((nearest, moment) =>
            Math.abs((moment.timeMs ?? 0) - searchTime * 1000) <
            Math.abs((nearest.timeMs ?? 0) - searchTime * 1000)
              ? moment
              : nearest,
          ),
        )
      : -1;
  const selectedIndex =
    seekIndex >= 0
      ? seekIndex
      : Math.min(Math.max((activeMoment ?? 1) - 1, 0), Math.max(timedMoments.length - 1, 0));
  const selectedMoment = timedMoments[selectedIndex];

  return (
    <div className="ambient grain min-h-[100dvh] bg-cream">
      <main className="mx-auto w-full max-w-4xl px-4 pb-24 pt-10 md:px-8">
        {/* score bento */}
        <div className="grid gap-3 md:grid-cols-3">
          <div className="rise-in rounded-card bg-espresso p-6 text-cream">
            <p className="text-[10px] uppercase tracking-[0.2em] text-cream/60">
              <FormattedMessage id="report.overall" />
            </p>
            <p className="mt-2 font-display text-5xl font-extrabold tabular-nums">
              {report.overall_score}
              <span className="text-xl text-cream/60"> /10</span>
            </p>
          </div>
          <div
            className="rise-in rounded-card bg-paper p-6 ring-1 ring-hairline"
            style={{ "--rise-delay": "120ms" } as React.CSSProperties}
          >
            <p className="text-[10px] uppercase tracking-[0.2em] font-medium text-espresso-soft">
              <FormattedMessage id="report.coverage" />
            </p>
            <p className="mt-2 font-display text-5xl font-extrabold">
              {report.coverage_pct}
              <span className="text-xl text-espresso-soft">%</span>
            </p>
          </div>
          <div
            className="rise-in rounded-card bg-persimmon-faint p-6"
            style={{ "--rise-delay": "240ms" } as React.CSSProperties}
          >
            <p className="text-[10px] uppercase tracking-[0.2em] font-medium text-persimmon-deep">
              <FormattedMessage id="report.session" />
            </p>
            <p className="mt-2 font-display text-xl font-bold">
              {session &&
                intl.formatMessage({
                  id: session.mode === "coach" ? "setup.mode.coach" : "setup.mode.interview",
                })}{" "}
              · {session?.duration_min} min
            </p>
          </div>
        </div>

        {timedMoments.length > 0 ? (
          <section className="rise-in framed-card-compact mt-8 p-4" aria-labelledby="moments-title">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <h2
                id="moments-title"
                className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-ink"
              >
                <FormattedMessage id="report.moments" />
              </h2>
              <p className="text-sm text-muted-ink">
                <FormattedMessage id="report.momentsHint" values={{ count: moments.length }} />
              </p>
            </div>
            <div className="relative mt-4 h-20" role="list" aria-label="moments">
              <div className="absolute inset-0 flex items-center gap-[3px]" aria-hidden="true">
                {Array.from({ length: 72 }, (_, index) => (
                  <span
                    key={index}
                    className={`flex-1 rounded-full ${index % 9 < 4 ? "bg-soft/55" : "bg-line"}`}
                    style={{
                      height: `${18 + Math.abs(Math.sin(index * 0.7) * Math.sin(index * 0.21 + 1)) * 70}%`,
                    }}
                  />
                ))}
              </div>
              {selectedMoment ? (
                <span
                  aria-hidden="true"
                  className="absolute -top-1 bottom-0 w-0.5 rounded-full bg-salmon transition-[left] duration-500 ease-out-expo"
                  style={{ left: `${selectedMoment.position * 100}%` }}
                />
              ) : null}
              {timedMoments.map((moment, index) => {
                const active = selectedMoment === moment;
                const seconds =
                  moment.timeMs !== undefined ? Math.round(moment.timeMs / 1000) : undefined;
                const query =
                  seconds !== undefined
                    ? `moment=${index + 1}&t=${seconds}`
                    : `moment=${index + 1}`;
                return (
                  <button
                    key={`${moment.competency.name}-${index}`}
                    type="button"
                    role="listitem"
                    aria-label={`moment ${index + 1}: ${moment.competency.name}`}
                    aria-current={active ? "true" : undefined}
                    onClick={() =>
                      navigate({
                        href: withLocale(locale, `/report/${id}?${query}`),
                        replace: true,
                      })
                    }
                    className={`absolute top-1/2 z-10 size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-surface transition-transform focus-visible:outline-2 focus-visible:outline-salmon ${
                      active ? "scale-125" : "hover:scale-125"
                    } ${
                      moment.evidence.verdict === "worked"
                        ? "bg-ok"
                        : moment.evidence.verdict === "improve"
                          ? "bg-butter"
                          : "bg-salmon"
                    }`}
                    style={{ left: `${moment.position * 100}%` }}
                  />
                );
              })}
            </div>
            {selectedMoment ? (
              <figure className="mt-4 rounded-xl bg-elevated p-4">
                <blockquote className="text-base leading-relaxed text-ink">
                  “{selectedMoment.evidence.quote}”
                </blockquote>
                <figcaption className="mt-2 font-mono text-xs uppercase tracking-[0.1em] text-muted-ink">
                  {selectedMoment.timeMs !== undefined
                    ? formatClock(selectedMoment.timeMs)
                    : `moment ${(selectedIndex + 1).toString().padStart(2, "0")}`}{" "}
                  · {selectedMoment.competency.name} ·{" "}
                  <FormattedMessage
                    id="report.turn"
                    values={{ n: selectedMoment.evidence.turn_seq }}
                  />
                </figcaption>
              </figure>
            ) : null}
          </section>
        ) : null}

        {/* competencies */}
        <h2 className="mt-12 text-[10px] uppercase tracking-[0.2em] font-medium text-espresso-soft">
          <FormattedMessage id="report.competencies" />
        </h2>
        <div className="mt-4 space-y-4">
          {report.competencies.map((c, i) => (
            <div
              key={c.name}
              className="rise-in rounded-card bg-paper p-2 ring-1 ring-hairline"
              style={
                {
                  "--rise-delay": `${Math.min(i * 90, 450)}ms`,
                } as React.CSSProperties
              }
            >
              <div className="rounded-[calc(1.5rem-0.375rem)] bg-cream p-5">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                  <span className="font-display font-semibold">{c.name}</span>
                  <span className="font-display text-lg font-bold text-persimmon">
                    {c.score.toFixed(1)}
                  </span>
                </div>
                <div className="mt-2 h-2 rounded-full bg-cream-deep">
                  <div
                    className="h-2 rounded-full bg-persimmon transition-all duration-700 ease-[cubic-bezier(0.32,0.72,0,1)]"
                    style={{ width: `${c.score * 10}%` }}
                  />
                </div>
                <ul className="mt-4 space-y-2">
                  {c.evidence.map((e, ei) => (
                    <li
                      key={ei}
                      id={`moment-${timedMoments.findIndex((moment) => moment.competency === c && moment.evidence === e) + 1}`}
                      ref={(node) => {
                        const index = timedMoments.findIndex(
                          (moment) => moment.competency === c && moment.evidence === e,
                        );
                        if (node && index === selectedIndex) {
                          node.scrollIntoView({ block: "center", behavior: "smooth" });
                        }
                      }}
                      className={`flex flex-wrap items-baseline gap-2 rounded-lg px-2 py-1 text-sm ${
                        timedMoments.findIndex(
                          (moment) => moment.competency === c && moment.evidence === e,
                        ) === selectedIndex
                          ? "bg-salmon-wash ring-1 ring-salmon/35"
                          : ""
                      }`}
                    >
                      <Badge
                        variant="ghost"
                        className={`px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${VERDICT_TONE[e.verdict] ?? ""}`}
                      >
                        {e.verdict}
                      </Badge>
                      <span className="text-espresso-soft">“{e.quote}”</span>
                      <span className="text-xs text-espresso-soft">
                        <FormattedMessage id="report.turn" values={{ n: e.turn_seq }} />
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ))}
        </div>

        <div className="mt-12 flex justify-center">
          <Button
            onClick={startCoach}
            title={intl.formatMessage({ id: "report.practiceHint" })}
            className="group max-w-full rounded-full bg-white/60 px-7 py-3.5 h-auto font-display font-semibold text-espresso-soft ring-1 ring-hairline transition-fluid hover:text-espresso hover:ring-persimmon/50"
          >
            <FormattedMessage id="report.practiceWeak" />
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-espresso/5">
              →
            </span>
          </Button>
        </div>
      </main>
    </div>
  );
}
