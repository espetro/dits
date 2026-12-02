import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { Check, ChevronDown, Download, ListChecks, Trash2 } from "lucide-react";
import * as React from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { toast } from "sonner";

import { Button } from "../../components/vendor/button";
import { Checkbox } from "../../components/vendor/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "../../components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/vendor/dropdown-menu";
import { useLocale, withLocale } from "../../lib/locale-href";
import { $serverDriven } from "../../lib/runtime";
import { sessionStore } from "../../lib/session-store-port";
import { useHydrated, useSsrStore } from "../../lib/ssr";
import { SSR_SERVER_DRIVEN } from "../../lib/public-site";
import type { SessionDto } from "../../lib/api";

interface HistorySearch {
  persona?: string;
  select?: boolean;
  sel?: string;
  confirm?: string;
  export?: boolean;
}

export const Route = createFileRoute("/{-$locale}/history")({
  validateSearch: (search: Record<string, unknown>): HistorySearch => ({
    persona: typeof search.persona === "string" ? search.persona : undefined,
    select: search.select === true || search.select === "1" || search.select === "true",
    sel: typeof search.sel === "string" ? search.sel : undefined,
    confirm: typeof search.confirm === "string" ? search.confirm : undefined,
    export: search.export === true || search.export === "1" || search.export === "true",
  }),
  component: HistoryPage,
});

function personaKey(session: SessionDto): string {
  return (
    session.persona ??
    (session.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") ||
      "session")
  );
}

function sessionHref(locale: string, session: SessionDto): string {
  if (session.status === "reported") return withLocale(locale, `/report/${session.id}`);
  if (session.status === "finished") return withLocale(locale, `/finish/${session.id}`);
  return withLocale(locale, `/interview/${session.id}`);
}

function downloadJson(filename: string, value: unknown) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function HistoryPage() {
  const intl = useIntl();
  const locale = useLocale();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const search = Route.useSearch();
  const hydrated = useHydrated();
  const serverDriven = useSsrStore($serverDriven, SSR_SERVER_DRIVEN);
  const clientOnly = !serverDriven;
  const store = sessionStore(clientOnly);
  const [hiddenIds, setHiddenIds] = React.useState<ReadonlySet<string>>(new Set());
  const deleteTimers = React.useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const { data: sessions = [], isLoading } = useQuery({
    queryKey: ["revision-history", clientOnly],
    queryFn: async () =>
      (await store.listSessions()).sort((a, b) => b.created_at.localeCompare(a.created_at)),
    enabled: hydrated,
    retry: false,
  });

  const selectedIds = React.useMemo(
    () => new Set((search.sel ?? "").split(",").filter(Boolean)),
    [search.sel],
  );
  const selecting = search.select === true;
  const personaLabel = (session: SessionDto) => {
    const key = personaKey(session);
    const presetId = `setup.preset.${key}`;
    return presetId in intl.messages ? intl.formatMessage({ id: presetId }) : key;
  };
  const personas = Array.from(
    new Map(sessions.map((session) => [personaKey(session), personaLabel(session)])).entries(),
  );
  const visible = sessions.filter(
    (session) =>
      !hiddenIds.has(session.id) && (!search.persona || personaKey(session) === search.persona),
  );
  const selectedVisible = visible.filter((session) => selectedIds.has(session.id));
  const allVisibleSelected = visible.length > 0 && selectedVisible.length === visible.length;
  const someVisibleSelected = selectedVisible.length > 0 && !allVisibleSelected;

  const setSearch = (patch: Partial<HistorySearch>) => {
    void navigate({
      to: ".",
      search: { ...search, ...patch },
      replace: true,
    });
  };

  const setSelected = (ids: ReadonlySet<string>) => {
    setSearch({ sel: ids.size ? Array.from(ids).join(",") : undefined });
  };

  const toggleSelected = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const invalidateSessions = () =>
    void queryClient.invalidateQueries({ queryKey: ["revision-history"] });

  const scheduleDelete = (doomed: SessionDto[]) => {
    if (doomed.length === 0) return;
    const ids = doomed.map((session) => session.id);
    const timerKey = [...ids].sort().join(",");
    setHiddenIds((previous) => new Set([...previous, ...ids]));
    const timer = setTimeout(() => {
      deleteTimers.current.delete(timerKey);
      void store.deleteSessions(ids).then(invalidateSessions);
    }, 7_000);
    deleteTimers.current.set(timerKey, timer);
    const message =
      doomed.length === 1
        ? intl.formatMessage({ id: "history.deletedOne" }, { title: doomed[0]!.title })
        : intl.formatMessage({ id: "history.deletedMany" }, { n: doomed.length });
    toast(message, {
      duration: 7_000,
      action: {
        label: intl.formatMessage({ id: "history.undo" }),
        onClick: () => {
          const pending = deleteTimers.current.get(timerKey);
          if (pending) clearTimeout(pending);
          deleteTimers.current.delete(timerKey);
          setHiddenIds((previous) => {
            const next = new Set(previous);
            for (const id of ids) next.delete(id);
            return next;
          });
        },
      },
    });
  };

  const deleteSelected = () => {
    scheduleDelete(sessions.filter((item) => selectedIds.has(item.id)));
    setSearch({ confirm: undefined, select: false, sel: undefined });
  };

  const exportJson = async (copy: boolean) => {
    const ids = selectedIds.size ? Array.from(selectedIds) : undefined;
    const bundle = await store.exportSessions(ids);
    if (copy) {
      await navigator.clipboard?.writeText(JSON.stringify(bundle, null, 2));
      toast.success(intl.formatMessage({ id: "history.exportCopied" }));
    } else {
      downloadJson(`di-sessions-${new Date().toISOString().slice(0, 10)}.json`, bundle);
    }
  };

  useExportSearchParam(
    search.export === true,
    hydrated && !isLoading,
    () => exportJson(false),
    () => setSearch({ export: undefined }),
  );

  return (
    <div className="min-h-[calc(100dvh-4rem)] bg-ground">
      <main className="mx-auto w-full max-w-6xl px-5 pb-24 pt-12 md:px-10">
        <h1 className="rise-in font-body text-5xl font-medium tracking-[-0.04em] md:text-6xl">
          <FormattedMessage id="history.pageTitle" />
        </h1>
        <p
          className="rise-in mt-3 text-lg text-muted-ink"
          style={{ "--rise-delay": "80ms" } as React.CSSProperties}
        >
          <FormattedMessage id="history.machineCount" values={{ n: sessions.length }} />
        </p>

        <div
          className="rise-in mt-9 flex flex-wrap items-center gap-3"
          style={{ "--rise-delay": "160ms" } as React.CSSProperties}
        >
          <div
            className="flex flex-wrap gap-1.5"
            aria-label={intl.formatMessage({ id: "history.filters" })}
          >
            <FilterChip
              active={!search.persona}
              label={intl.formatMessage({ id: "history.all" })}
              onClick={() => setSearch({ persona: undefined })}
            />
            {personas.map(([key, label]) => (
              <FilterChip
                key={key}
                active={search.persona === key}
                label={label}
                onClick={() => setSearch({ persona: key })}
              />
            ))}
          </div>
          <div className="ml-auto flex items-center gap-2">
            {selecting ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const next = new Set(selectedIds);
                    if (allVisibleSelected) visible.forEach((session) => next.delete(session.id));
                    else visible.forEach((session) => next.add(session.id));
                    setSelected(next);
                  }}
                  className="flex min-h-10 items-center gap-2 rounded-xl px-3 text-sm font-medium text-ink hover:bg-elevated"
                >
                  <Checkbox
                    checked={
                      allVisibleSelected ? true : someVisibleSelected ? "indeterminate" : false
                    }
                    aria-label={intl.formatMessage({ id: "history.selectAll" })}
                    className="pointer-events-none size-4"
                  />
                  <FormattedMessage id="history.all" />
                </button>
                <span className="text-sm text-muted-ink">
                  <FormattedMessage id="history.selected" values={{ n: selectedIds.size }} />
                </span>
                <ExportMenu onExport={(copy) => void exportJson(copy)} />
                <Button
                  type="button"
                  variant="outline"
                  disabled={selectedIds.size === 0}
                  onClick={() => setSearch({ confirm: "delete" })}
                  className="h-10 rounded-xl border-line bg-surface px-4 text-salmon-text hover:bg-salmon-wash"
                >
                  <Trash2 className="size-4" aria-hidden="true" />
                  <FormattedMessage id="history.delete" />
                </Button>
                <Button
                  type="button"
                  onClick={() => setSearch({ select: false, sel: undefined, confirm: undefined })}
                  className="h-10 rounded-xl bg-ink px-4 text-ground hover:bg-soft"
                >
                  <FormattedMessage id="history.done" />
                </Button>
              </>
            ) : (
              <>
                <ExportMenu onExport={(copy) => void exportJson(copy)} />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setSearch({ select: true })}
                  className="h-10 rounded-xl border-line bg-surface px-4 hover:bg-elevated"
                >
                  <ListChecks className="size-4" aria-hidden="true" />
                  <FormattedMessage id="history.select" />
                </Button>
              </>
            )}
          </div>
        </div>

        <section className="mt-6 overflow-hidden rounded-[14px] border border-line bg-surface shadow-[0_0_0_7px_var(--color-elevated),0_0_0_8px_var(--color-line)]">
          {isLoading ? (
            <p className="p-8 text-sm text-muted-ink">
              <FormattedMessage id="history.loading" />
            </p>
          ) : visible.length === 0 ? (
            <div className="flex min-h-72 flex-col items-center justify-center p-8 text-center">
              <h2 className="text-2xl font-medium tracking-[-0.03em]">
                <FormattedMessage id="history.noneTitle" />
              </h2>
              <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted-ink">
                <FormattedMessage id="history.noneBody" />
              </p>
              <Button
                type="button"
                onClick={() => void navigate({ href: withLocale(locale, "/setup") })}
                className="mt-6 h-auto rounded-xl bg-ink px-5 py-3 text-ground hover:bg-soft"
              >
                <FormattedMessage id="history.startSession" />
              </Button>
            </div>
          ) : (
            visible.map((session, index) => (
              <HistoryRow
                key={session.id}
                session={session}
                locale={locale}
                selecting={selecting}
                selected={selectedIds.has(session.id)}
                first={index === 0}
                onToggle={() => toggleSelected(session.id)}
                onDelete={() => scheduleDelete([session])}
              />
            ))
          )}
        </section>
      </main>

      <Dialog
        open={search.confirm === "delete"}
        onOpenChange={(open) => {
          if (!open) setSearch({ confirm: undefined });
        }}
      >
        <DialogContent className="rounded-[14px] border-line bg-surface">
          <DialogTitle className="text-2xl font-medium tracking-[-0.03em]">
            <FormattedMessage id="history.deleteTitle" values={{ n: selectedIds.size }} />
          </DialogTitle>
          <DialogDescription>
            <FormattedMessage id="history.deleteBody" />
          </DialogDescription>
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => void exportJson(false)}
              className="rounded-xl border-line"
            >
              <Download className="size-4" aria-hidden="true" />
              <FormattedMessage id="history.exportFirst" />
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setSearch({ confirm: undefined })}
              className="rounded-xl border-line"
            >
              <FormattedMessage id="history.cancel" />
            </Button>
            <Button
              type="button"
              onClick={deleteSelected}
              className="rounded-xl bg-salmon-text text-white hover:bg-salmon-text/90"
            >
              <FormattedMessage id="history.delete" />
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** `?export=1` is a one-shot deep link: run it once, then clear the flag. */
function useExportSearchParam(
  active: boolean,
  ready: boolean,
  run: () => Promise<void>,
  done: () => void,
) {
  const handled = React.useRef(false);
  React.useEffect(
    function runHistoryExportParam() {
      if (!active) {
        handled.current = false;
        return;
      }
      if (!ready || handled.current) return;
      handled.current = true;
      void run().finally(done);
    },
    [active, ready, run, done],
  );
}

function FilterChip({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`min-h-9 rounded-full border px-4 text-sm font-medium transition-colors ${
        active
          ? "border-ink bg-ink text-ground"
          : "border-line bg-surface text-muted-ink hover:bg-elevated hover:text-ink"
      }`}
    >
      {label}
    </button>
  );
}

function ExportMenu({ onExport }: { onExport: (copy: boolean) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className="h-10 rounded-xl border-line bg-surface px-4 hover:bg-elevated"
        >
          <Download className="size-4" aria-hidden="true" />
          <FormattedMessage id="history.export" />
          <ChevronDown className="size-3.5" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 rounded-[14px] border-line bg-surface p-1.5">
        <DropdownMenuItem
          className="cursor-pointer rounded-[9px] px-3 py-2.5"
          onSelect={() => onExport(false)}
        >
          <Download className="size-4" aria-hidden="true" />
          <span>
            <FormattedMessage id="history.downloadJson" />
            <small className="block text-xs text-muted-ink">
              <FormattedMessage id="history.downloadJsonHint" />
            </small>
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem
          className="cursor-pointer rounded-[9px] px-3 py-2.5"
          onSelect={() => onExport(true)}
        >
          <Check className="size-4" aria-hidden="true" />
          <span>
            <FormattedMessage id="history.copyJson" />
            <small className="block text-xs text-muted-ink">
              <FormattedMessage id="history.copyJsonHint" />
            </small>
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function durationLabel(session: SessionDto): string {
  if (typeof session.duration_actual_s === "number") {
    return `${Math.max(1, Math.round(session.duration_actual_s / 60))} min`;
  }
  return `${session.duration_min} min`;
}

interface HistoryRowProps {
  session: SessionDto;
  locale: string;
  selecting: boolean;
  selected: boolean;
  first: boolean;
  onToggle: () => void;
  onDelete: () => void;
}

function HistoryRow({
  session,
  locale,
  selecting,
  selected,
  first,
  onToggle,
  onDelete,
}: HistoryRowProps) {
  const intl = useIntl();
  const date = new Intl.DateTimeFormat(intl.locale, { month: "short", day: "numeric" }).format(
    new Date(session.created_at),
  );
  const inner = (
    <>
      {selecting ? (
        <Checkbox
          checked={selected}
          onCheckedChange={onToggle}
          aria-label={intl.formatMessage({ id: "history.selectRow" }, { title: session.title })}
          className="size-5"
        />
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xl font-medium tracking-[-0.02em] text-ink">
          {session.title}
        </span>
        <span className="mt-1 block text-sm text-muted-ink">
          {date} · {durationLabel(session)} ·{" "}
          <FormattedMessage id={`history.status.${session.status}`} />
        </span>
      </span>
      <span className="hidden text-right font-mono text-sm text-muted-ink sm:block">
        {session.has_report && typeof session.overall_score === "number" ? (
          <>
            <span className="block text-base text-ink">{session.overall_score.toFixed(1)}/10</span>
            {typeof session.score_delta === "number" ? (
              <span className={session.score_delta >= 0 ? "text-ok" : "text-salmon-text"}>
                {session.score_delta >= 0 ? "+" : ""}
                {session.score_delta.toFixed(1)}
              </span>
            ) : null}
          </>
        ) : (
          session.mode
        )}
      </span>
      <button
        type="button"
        aria-label={intl.formatMessage({ id: "history.deleteRow" }, { title: session.title })}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onDelete();
        }}
        className="grid size-9 place-items-center rounded-[9px] text-muted-ink opacity-100 transition-colors hover:bg-salmon-wash hover:text-salmon-text md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
      >
        <Trash2 className="size-4" aria-hidden="true" />
      </button>
    </>
  );
  const className = `group flex w-full items-center gap-4 px-5 py-5 text-left transition-colors hover:bg-elevated ${
    first ? "" : "border-t border-line"
  }`;
  if (selecting) {
    return (
      <div
        className={className}
        onClick={onToggle}
        role="button"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onToggle();
          }
        }}
      >
        {inner}
      </div>
    );
  }
  return (
    <Link to={sessionHref(locale, session)} className={className}>
      {inner}
    </Link>
  );
}
