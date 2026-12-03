import type { Context } from "hono";
import {
  APP_VERSION,
  AgentCheckSchema,
  AppErrorSchema,
  checksForCode,
  diCodeForLegacy,
} from "@di/shared";
import type { AgentCheck, AppError, AppErrorCode } from "@di/shared";
import * as v from "valibot";
import { currentRequestId } from "../request-context";
import { logEvent } from "../log";
import { metrics } from "../metrics";

/** Recent AppError-shaped failures surfaced on GET /v1/health (ring, newest last). */
const RECENT_LIMIT = 20;
const recentErrors: AppError[] = [];

export function recentAppErrors(): AppError[] {
  return [...recentErrors];
}

export function resetRecentAppErrors(): void {
  recentErrors.length = 0;
}

export interface ApiErrorOptions {
  /** HTTP status. */
  status: number;
  /** legacy lowercase wire code (kept for existing callers). */
  code: string;
  /** one-sentence cause */
  message: string;
  /** explicit DI_* code; defaults to the legacy mapping. */
  diCode?: AppErrorCode;
  sessionId?: string;
  checks?: AgentCheck[];
  retryable?: boolean;
}

/**
 * The one error envelope: `{ error, code, details: AppError }`. The legacy
 * `code` stays for old callers; `details` carries the stable DI_* contract
 * whose `context.ref` is this request's x-request-id, so the error page's
 * agent paste lands on the exact log lines.
 */
export function apiError(c: Context, opts: ApiErrorOptions): Response {
  const diCode = opts.diCode ?? diCodeForLegacy(opts.code);
  const appError = v.parse(AppErrorSchema, {
    code: diCode,
    message: opts.message,
    status: opts.status,
    context: {
      app_version: APP_VERSION,
      os: process.platform,
      at: new Date().toISOString(),
      ref: currentRequestId(),
      session_id: opts.sessionId,
    },
    checks: v.parse(v.array(AgentCheckSchema), opts.checks ?? checksForCode(diCode)),
    retryable: opts.retryable ?? opts.status >= 500,
  });
  recentErrors.push(appError);
  if (recentErrors.length > RECENT_LIMIT)
    recentErrors.splice(0, recentErrors.length - RECENT_LIMIT);
  metrics.increment("errors.raised", { code: diCode });
  logEvent({
    event: "error.raised",
    level: "error",
    session_id: opts.sessionId,
    code: diCode,
    legacy_code: opts.code,
    status: opts.status,
    ref: appError.context.ref,
  });
  return c.json({ error: opts.message, code: opts.code, details: appError }, opts.status as never);
}
