import { useEffect } from "react";
import type { ReactNode } from "react";
import {
  HeadContent,
  Link,
  Outlet,
  Scripts,
  createRootRoute,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import { FormattedMessage } from "react-intl";

import { AppIntlProvider, intlFor, useHtmlLang, useIsRtl } from "../locales/i18n";
import { errorDetail } from "../lib/errors";
import { APP_VERSION, buildAgentPrompt } from "@di/shared";
import { Button } from "../components/vendor/button";
import { AppNav } from "../components/app-nav";
import { Orb } from "../components/orb";
import { CopyForAgentButton } from "../components/copy-for-agent-button";
import { SettingsDialogHost } from "../components/settings-dialog";
import { VoiceConsentDialog } from "../components/voice-consent-dialog";
import { localeFromPathname, withLocale } from "../lib/locale-href";
import { maybeSeedFixtures } from "../lib/dev-fixtures";
import { Toaster } from "sonner";
import "../theme.css";

export const Route = createRootRoute({
  component: RootDocument,
  errorComponent: RouteError,
  notFoundComponent: NotFound,
  head: () => ({
    meta: [
      {
        name: "viewport",
        content: "width=device-width, initial-scale=1.0, viewport-fit=cover",
      },
    ],
  }),
});

function RootDocument() {
  const isRtl = useIsRtl();
  const htmlLang = useHtmlLang();

  // RTL support at the html level (e.g. for ar).
  useEffect(() => {
    document.documentElement.dir = isRtl ? "rtl" : "ltr";
  }, [isRtl]);

  // Dev fixture seeding: no-op unless DEV && ?fixtures=1|reset (see lib/dev-fixtures).
  useEffect(() => {
    void maybeSeedFixtures().catch((err) => console.warn("fixtures seed failed", err));
  }, []);

  return (
    <html lang={htmlLang} dir={isRtl ? "rtl" : "ltr"}>
      <head>
        <HeadContent />
      </head>
      <body>
        <AppIntlProvider>
          <AppNavSlot />
          <Outlet />
          <SettingsDialogHost />
          <VoiceConsentDialog />
          {/* global, out-of-context events only (voice/report failures) */}
          <Toaster
            position="bottom-center"
            richColors
            toastOptions={{
              style: {
                background: "var(--color-surface)",
                color: "var(--color-ink)",
                border: "1px solid var(--color-line)",
              },
            }}
          />
        </AppIntlProvider>
        <Scripts />
      </body>
    </html>
  );
}

/**
 * Root-route fallback screens render in place of the tree, so they mount
 * their own provider shell and cannot depend on route content being healthy.
 */
function RouteError({ error, reset }: { error: unknown; reset?: () => void }) {
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const message = errorDetail(intlFor(localeFromPathname(pathname)), error);
  const retry = () => {
    if (reset) reset();
    else void router.invalidate();
  };
  const agentCopy = buildAgentPrompt({
    code: "DI_INTERNAL",
    message,
    status: 500,
    context: {
      app_version: APP_VERSION,
      os: typeof navigator === "undefined" ? "unknown" : navigator.platform,
      at: new Date().toISOString(),
    },
    checks: [
      { step: `retry ${pathname} once; session data is stored separately` },
      {
        step: "inspect the browser console and the di server log for the same error text",
        command: "tail -n 200 .di/logs/di.log",
      },
    ],
    retryable: true,
  });
  return (
    <ErrorShell>
      <Orb state="warn" size={104} />
      <h1 className="mt-8 max-w-3xl font-body text-5xl font-medium tracking-[-0.04em] text-balance">
        Something went wrong.
      </h1>
      <p className="mt-4 max-w-xl text-lg leading-relaxed text-muted-ink">
        Your session is saved. Try again, or copy the details and checks for your agent.
      </p>
      <pre className="mt-7 max-w-full overflow-x-auto rounded-xl border border-line bg-surface p-4 text-left font-mono text-xs leading-relaxed text-soft shadow-[0_0_0_5px_var(--color-elevated),0_0_0_6px_var(--color-line)]">
        {message}
      </pre>
      <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
        <Button
          type="button"
          onClick={retry}
          className="h-auto rounded-xl bg-ink px-6 py-3 text-base font-medium text-ground hover:bg-soft"
        >
          <FormattedMessage id="error.retry" />
        </Button>
        <CopyForAgentButton text={agentCopy} />
      </div>
    </ErrorShell>
  );
}

function NotFound() {
  const pathname = useLocation({ select: (location) => location.pathname });
  return (
    <ErrorShell>
      <Orb state="dim" size={104} />
      <h1 className="mt-8 max-w-3xl font-body text-5xl font-medium tracking-[-0.04em] text-balance">
        That page doesn’t exist.
      </h1>
      <p className="mt-4 max-w-xl text-lg leading-relaxed text-muted-ink">
        The link may be old, or it was typed wrong.
      </p>
      <p className="mt-5 rounded-lg border border-line bg-elevated px-3 py-2 font-mono text-sm text-muted-ink">
        {pathname}
      </p>
      <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
        <ErrorLink href="/setup" primary>
          Start a session →
        </ErrorLink>
        <ErrorLink href="/history">Open history</ErrorLink>
      </div>
    </ErrorShell>
  );
}

function ErrorLink({
  href,
  primary = false,
  children,
}: {
  href: string;
  primary?: boolean;
  children: ReactNode;
}) {
  const locale = localeFromPathname(useLocation({ select: (location) => location.pathname }));
  return (
    <Link
      to={withLocale(locale, href)}
      className={`inline-flex min-h-11 items-center rounded-xl px-5 py-3 text-base font-medium transition-transform active:scale-[0.98] ${
        primary
          ? "bg-ink text-ground hover:bg-soft"
          : "border border-line bg-surface text-ink hover:bg-elevated"
      }`}
    >
      {children}
    </Link>
  );
}

/** Full-page shell with its own IntlProvider (URL-derived locale, en fallback). */
function ErrorShell({ children }: { children: ReactNode }) {
  return (
    <AppIntlProvider>
      <div className="flex min-h-[100dvh] flex-col bg-ground text-ink">
        <AppNav />
        <main className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
          {children}
        </main>
      </div>
    </AppIntlProvider>
  );
}

function AppNavSlot() {
  const pathname = useLocation({ select: (location) => location.pathname });
  return <AppNav dark={/\/interview\//.test(pathname)} />;
}
