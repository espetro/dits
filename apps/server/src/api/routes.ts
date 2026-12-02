import { Hono } from "hono";
import type { Context } from "hono";
import * as v from "valibot";
import { APP_VERSION, HealthResponseSchema, RelayQuerySchema, ReportSchema } from "@di/shared";
import type { Config, DataResetResponse } from "@di/shared";
import { vValidator } from "@hono/valibot-validator";
import type { Db } from "../store/db";
import { writeFile } from "node:fs/promises";
import type { ReportLlm } from "../report/generate";
import { generateReport } from "../report/generate";
import { testRoutes } from "./test-mode";
import { providerSettingsRoutes } from "./provider-settings";
import { apiError, recentAppErrors } from "./errors";
import { deleteAllData } from "../store/reset";
import { ping } from "../store/db";
import {
  builtinModelsStatus,
  builtinPullProgress,
  clearBuiltinModels,
} from "../voice/builtin/models.ts";
import type { LlmPort } from "../voice/llm";
import type { TtsPort } from "../voice/tts";
import {
  configWithResolvedProviders,
  loadEffectiveProviderConfig,
} from "../config/resolve-provider-settings";
import { metrics, msSinceLlmFailure } from "../metrics";
import { logEvent } from "../log";
import { sessionRoutes } from "./session-routes";
import { voiceRoutes } from "./voice-routes";
import type { VoiceModelResolver } from "./voice-routes";
import { toTurn } from "./session-rows";

export type { SttTestPort, TtsTestPort } from "./voice-routes";

/** Request headers the relay forwards upstream; everything else (cookies, origin, ...) is dropped. */
const RELAY_FORWARD_HEADERS = ["authorization", "content-type", "cf-turnstile-response"] as const;

interface RelayUpstreamInit {
  method: string;
  headers: Record<string, string>;
  body: ReadableStream<unknown> | null;
  signal: AbortSignal | null;
  redirect: RequestRedirect;
}

function relayForwardHeaders(req: Request): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const name of RELAY_FORWARD_HEADERS) {
    const value = req.headers.get(name);
    if (value !== null) headers[name] = value;
  }
  return headers;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

class RelayUpstreamError extends Error {
  constructor(cause: unknown) {
    super(`upstream fetch failed: ${cause}`);
    this.cause = cause;
  }
}

/** Streams a relayed Response with content-type only; null body degrades to empty. */
function relayResponse(c: Context, upstream: Response): Response {
  const contentType = upstream.headers.get("content-type");
  const headers: Record<string, string> = {};
  if (contentType) headers["content-type"] = contentType;
  // upstream.body is null only for empty upstream responses (204/304, HEAD),
  // where an empty body is already the correct response. Hono's c.body
  // overloads reject mixed shapes, so build the Response directly.
  return new Response(upstream.body, { status: upstream.status, headers });
}

async function relayFetchUpstream(upstream: string, init: RelayUpstreamInit): Promise<Response> {
  try {
    return await fetch(upstream, init);
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new RelayUpstreamError(err);
  }
}

/**
 * /v1/* REST API. Valibot-validated request/response contracts from @di/shared.
 * In DI_TEST_MODE extra debug routes under /v1/test/* are mounted (see test-mode.ts).
 * Session CRUD/list/export/turns live in session-routes.ts; audio + voice-model
 * routes in voice-routes.ts.
 */
export function apiRoutes(
  db: Db,
  opts: {
    testMode: boolean;
    /** base config; enables the headless agent loop on REST text turns and /v1/health checks. */
    config?: Config;
    embeddings?: ReturnType<typeof import("../rag/ingest").embeddingsClientFromConfig>;
    /** LLM port for POST /sessions/:id/report; without it the route is 503. */
    reportLlm?: ReportLlm;
    /** Dynamic alternative to reportLlm, resolved per request so settings edits apply. */
    reportLlmFactory?: () => Promise<ReportLlm | undefined>;
    /** config.documents overrides for ingest caps/chunking/retrieval depth. */
    documents?: Config["documents"];
    /** Test seams for the headless agent loop behind REST text turns. */
    agentOverrides?: { llm?: LlmPort; tts?: TtsPort };
    /** builtin-voice model management (GET/POST/DELETE /voice/models). */
    voiceModels?: VoiceModelResolver;
    /** log file truncated by DELETE /data; empty/undefined = logging disabled. */
    logPath?: string;
  },
): Hono {
  const api = new Hono();

  api.route("/provider-settings", providerSettingsRoutes(db, { llmTest: opts.reportLlmFactory }));

  /** Resolve yaml+stored provider settings into a full effective Config. */
  const effectiveConfig = async (): Promise<Config | undefined> => {
    if (!opts.config) return undefined;
    const providers = await loadEffectiveProviderConfig(db, opts.config);
    return configWithResolvedProviders(opts.config, providers);
  };

  api.route(
    "/",
    sessionRoutes(db, {
      effectiveConfig,
      agentOverrides: opts.agentOverrides,
      documents: opts.documents,
      embeddings: opts.embeddings,
    }),
  );

  if (opts.voiceModels) api.route("/", voiceRoutes({ voiceModels: opts.voiceModels }));

  /**
   * Full server-side reset: every interview row, the builtin voice model
   * cache and the log file. Destructive; the web Settings "Data" pane is the
   * only caller and gates it behind a typed confirmation.
   */
  api.delete("/data", async (c) => {
    const sessions = await deleteAllData(db);
    if (opts.voiceModels) await clearBuiltinModels(opts.voiceModels.dataDir);
    if (opts.logPath) await writeFile(opts.logPath, "").catch(() => undefined);
    logEvent({ event: "data.reset", sessions });
    return c.json({ ok: true as const, sessions } satisfies DataResetResponse);
  });

  /**
   * Cheap probe for the offline page, mic-check chips and the reconnect
   * pill. Unauthenticated (exempted in security.ts), no secrets, no upstream
   * calls: llm 'unreachable' is derived from a recent pipeline failure.
   */
  let lastHealthChecks = "";
  api.get("/health", async (c) => {
    metrics.increment("health.probes");
    const dbOk = await ping(db);
    let llmCheck: "ok" | "unreachable" | "unconfigured" = "unconfigured";
    let voiceCheck: "ok" | "missing" | "downloading" | "unconfigured" = "unconfigured";
    const effective = await effectiveConfig().catch(() => undefined);
    if (effective?.llm?.base_url) {
      llmCheck = msSinceLlmFailure() < 60_000 ? "unreachable" : "ok";
    }
    if (opts.voiceModels) {
      try {
        const resolved = await opts.voiceModels.resolve();
        if (resolved.providers.stt === "builtin" || resolved.providers.tts === "builtin") {
          const status = await builtinModelsStatus(opts.voiceModels.dataDir);
          const download = builtinPullProgress();
          const sttMissing = resolved.providers.stt === "builtin" && !status.stt.installed;
          const ttsMissing = resolved.providers.tts === "builtin" && !status.tts.installed;
          voiceCheck = download ? "downloading" : sttMissing || ttsMissing ? "missing" : "ok";
        } else {
          voiceCheck = "ok";
        }
      } catch {
        voiceCheck = "unconfigured";
      }
    }
    const checks = {
      db: dbOk ? ("ok" as const) : ("down" as const),
      llm: llmCheck,
      voice_models: voiceCheck,
    };
    const checksKey = JSON.stringify(checks);
    if (lastHealthChecks && lastHealthChecks !== checksKey) {
      logEvent({ event: "health.changed", from: JSON.parse(lastHealthChecks), to: checks });
    }
    lastHealthChecks = checksKey;
    return c.json(
      v.parse(HealthResponseSchema, {
        ok: true,
        version: APP_VERSION,
        uptime_s: Math.round(process.uptime()),
        checks,
        errors: recentAppErrors(),
        metrics: metrics.snapshot(),
      }),
    );
  });

  /**
   * Generate (or return the existing) report via the configured LLM. This is
   * the path the SPA's finish -> report flow uses in server mode: reports
   * are produced here, PUT only stores externally-supplied ones.
   */
  api.post("/sessions/:id/report", async (c) => {
    const id = c.req.param("id");
    metrics.increment("report.requests");
    const startedAt = Date.now();
    logEvent({ event: "report.requested", session_id: id });
    const session = await db
      .selectFrom("sessions")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirst();
    if (!session)
      return apiError(c, { status: 404, code: "not_found", message: "session not found" });
    const existing = await db
      .selectFrom("reports")
      .select("data")
      .where("session_id", "=", id)
      .executeTakeFirst();
    if (existing) return c.json(JSON.parse(existing.data));
    const reportLlm = opts.reportLlm ?? (await opts.reportLlmFactory?.());
    if (!reportLlm)
      return apiError(c, {
        status: 503,
        code: "report_unconfigured",
        message: "report generation is not configured",
        sessionId: id,
      });
    const turns = await db
      .selectFrom("turns")
      .selectAll()
      .where("session_id", "=", id)
      .orderBy("seq")
      .execute();
    let report;
    try {
      report = await generateReport(reportLlm, {
        sessionId: id,
        title: session.title,
        mode: session.mode,
        turns: turns.map((t) => toTurn(t)),
      });
    } catch (err) {
      metrics.increment("report.failures");
      console.error(`[report] generation failed for ${id}: ${err}`);
      return apiError(c, {
        status: 502,
        code: "report_failed",
        message: "report generation failed",
        sessionId: id,
      });
    }
    metrics.observe("report.latency_ms", Date.now() - startedAt);
    await db
      .insertInto("reports")
      .values({
        session_id: id,
        overall_score: report.overall_score,
        coverage_pct: report.coverage_pct,
        data: JSON.stringify(report),
        generated_at: report.generated_at,
      })
      .onConflict((oc) => oc.column("session_id").doUpdateSet({ data: JSON.stringify(report) }))
      .execute();
    await db.updateTable("sessions").set({ status: "reported" }).where("id", "=", id).execute();
    logEvent({
      event: "report.generated",
      session_id: id,
      latency_ms: Date.now() - startedAt,
      score: report.overall_score,
    });
    return c.json(report, 201);
  });

  api.put("/sessions/:id/report", vValidator("json", ReportSchema), async (c) => {
    const id = c.req.param("id");
    const report = c.req.valid("json");
    if (report.session_id !== id)
      return apiError(c, {
        status: 400,
        code: "session_id_mismatch",
        message: "session id mismatch",
      });
    await db
      .insertInto("reports")
      .values({
        session_id: id,
        overall_score: report.overall_score,
        coverage_pct: report.coverage_pct,
        data: JSON.stringify(report),
        generated_at: report.generated_at,
      })
      .onConflict((oc) => oc.column("session_id").doUpdateSet({ data: JSON.stringify(report) }))
      .execute();
    await db.updateTable("sessions").set({ status: "reported" }).where("id", "=", id).execute();
    return c.json({ ok: true });
  });

  api.get("/sessions/:id/report", async (c) => {
    const row = await db
      .selectFrom("reports")
      .selectAll()
      .where("session_id", "=", c.req.param("id"))
      .executeTakeFirst();
    if (!row) return apiError(c, { status: 404, code: "not_found", message: "report not found" });
    return c.json(JSON.parse(row.data));
  });

  /**
   * Streaming passthrough relay for browser-mode provider calls (the SPA
   * cannot fetch openrouter/bifrost/... cross-origin). Method and body stream
   * through untouched so the client-side SSE parsing is reused verbatim;
   * only the allowlisted headers cross the boundary. Keys are never logged.
   */
  api.all(
    "/relay",
    vValidator("query", RelayQuerySchema, (result, c) => {
      if (!result.success) {
        return apiError(c, {
          status: 400,
          code: "relay_bad_url",
          message: "invalid url query parameter",
        });
      }
    }),
    async (c) => {
      const { url: upstream } = c.req.valid("query");
      const init: RelayUpstreamInit = {
        method: c.req.method,
        headers: relayForwardHeaders(c.req.raw),
        body: c.req.raw.body,
        signal: c.req.raw.signal,
        redirect: "manual",
      };
      let upstreamRes: Response;
      try {
        upstreamRes = await relayFetchUpstream(upstream, init);
      } catch (err) {
        if (err instanceof RelayUpstreamError) {
          // network-level failure (dns, refused, tls), not a client abort
          return apiError(c, {
            status: 502,
            code: "relay_upstream",
            message: "upstream fetch failed",
          });
        }
        // client abort: rethrow so Bun tears down the socket alongside the
        // already-aborted upstream request (fetch shares c.req.raw.signal).
        throw err;
      }
      return relayResponse(c, upstreamRes);
    },
  );

  // Voice WebSocket endpoint. Bun upgrades this in serveApp before the Hono
  // app sees it; this route only handles non-upgrade requests (documented
  // in .agents/docs, not openapi.json).
  api.get("/sessions/:id/voice", (c) =>
    apiError(c, {
      status: 426,
      code: "upgrade_required",
      message: "websocket upgrade required",
    }),
  );

  if (opts.testMode)
    api.route(
      "/test",
      testRoutes(db, { config: opts.config, agentOverrides: opts.agentOverrides }),
    );

  return api;
}
