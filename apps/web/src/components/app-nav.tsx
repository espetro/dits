import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { AudioLines, Clock, List, Mic, Plus, Settings } from "lucide-react";
import GithubIcon from "~icons/simple-icons/github";
import { FormattedMessage, useIntl } from "react-intl";

import { useLocale, withLocale } from "../lib/locale-href";
import { sessionStore } from "../lib/session-store-port";
import { useHydrated, useSsrStore } from "../lib/ssr";
import { $serverDriven } from "../lib/runtime";
import { SSR_SERVER_DRIVEN } from "../lib/public-site";
import { openSettings } from "./settings-nav";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./vendor/dropdown-menu";

interface AppNavProps {
  dark?: boolean;
}

function elapsedLabel(started: string): string {
  const elapsed = Math.max(0, Math.floor((Date.now() - Date.parse(started)) / 60000));
  return `${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`;
}

/**
 * Revision 3 global navbar. Forward-only destinations live in one menu;
 * system status no longer occupies header real estate.
 */
export function AppNav({ dark = false }: AppNavProps) {
  const intl = useIntl();
  const locale = useLocale();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const hydrated = useHydrated();
  const serverDriven = useSsrStore($serverDriven, SSR_SERVER_DRIVEN);
  const clientOnly = !serverDriven;
  const { data: ongoing } = useQuery({
    queryKey: ["ongoing-session", clientOnly],
    queryFn: async () => {
      const sessions = await sessionStore(clientOnly).listSessions();
      return sessions.find((session) => session.status === "interviewing");
    },
    enabled: hydrated,
    retry: false,
    refetchInterval: 30_000,
  });

  const go = (href: string) => void navigate({ href });
  const itemClass = `cursor-pointer rounded-[9px] px-3 py-2.5 text-[15px] font-medium ${
    dark ? "text-night-ink focus:bg-white/10" : "text-ink focus:bg-elevated"
  }`;
  const iconButtonClass = `grid size-10 place-items-center rounded-[10px] transition-colors ${
    dark ? "text-night-ink hover:bg-night-raised" : "text-ink hover:bg-elevated"
  }`;

  return (
    <header
      className={`sticky top-0 z-40 flex h-16 items-center justify-between border-b px-5 backdrop-blur-md md:px-7 ${
        dark ? "border-night-line bg-night/85 text-night-ink" : "border-line bg-ground/85 text-ink"
      }`}
    >
      <Link
        to={withLocale(locale, "/") as "/{-$locale}"}
        className="font-body text-[22px] font-semibold tracking-[-0.04em] transition-transform active:scale-[0.98]"
      >
        di<span className="text-salmon">.</span>
      </Link>
      <div className="flex items-center gap-1">
        <a
          href="https://github.com/espetro/dits"
          target="_blank"
          rel="noreferrer"
          aria-label={intl.formatMessage({ id: "a11y.github" })}
          title="GitHub"
          className={iconButtonClass}
        >
          <GithubIcon className="size-5" aria-hidden="true" />
        </a>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label="Menu" title="Menu" className={iconButtonClass}>
              <List className="size-5" aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            sideOffset={10}
            className={`w-72 rounded-[14px] p-1.5 shadow-[0_0_0_5px_var(--color-elevated),0_0_0_6px_var(--color-line),0_28px_48px_-22px_rgb(26_26_26/0.35)] ${
              dark ? "border-night-line bg-night-raised text-night-ink" : "border-line bg-surface"
            }`}
          >
            <DropdownMenuItem
              className={itemClass}
              aria-current={/\/setup$/.test(pathname) ? "page" : undefined}
              onSelect={() => go(withLocale(locale, "/setup"))}
            >
              <Plus className="size-[18px]" aria-hidden="true" />
              <FormattedMessage id="nav.newSession" />
            </DropdownMenuItem>
            {ongoing ? (
              <DropdownMenuItem
                className={itemClass}
                onSelect={() => go(withLocale(locale, `/interview/${ongoing.id}`))}
              >
                <Mic className="size-[18px]" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <FormattedMessage id="nav.ongoingSession" />
                  <small
                    className={`block text-[13px] font-normal ${dark ? "text-night-muted" : "text-muted-ink"}`}
                  >
                    {ongoing.title} · {elapsedLabel(ongoing.started_at ?? ongoing.created_at)}
                  </small>
                </span>
                <span className="ml-auto size-2 rounded-full bg-salmon" aria-hidden="true" />
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator className={dark ? "bg-night-line" : "bg-line"} />
            <DropdownMenuItem
              className={itemClass}
              aria-current={/\/history$/.test(pathname) ? "page" : undefined}
              onSelect={() => go(withLocale(locale, "/history"))}
            >
              <Clock className="size-[18px]" aria-hidden="true" />
              <FormattedMessage id="nav.history" />
            </DropdownMenuItem>
            <DropdownMenuItem
              className={itemClass}
              aria-current={/\/check$/.test(pathname) ? "page" : undefined}
              onSelect={() => go(withLocale(locale, "/check"))}
            >
              <AudioLines className="size-[18px]" aria-hidden="true" />
              <FormattedMessage id="nav.micCheck" />
            </DropdownMenuItem>
            <DropdownMenuItem className={itemClass} onSelect={() => openSettings("voice")}>
              <Settings className="size-[18px]" aria-hidden="true" />
              <FormattedMessage id="account.settings" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
