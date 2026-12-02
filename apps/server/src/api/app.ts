import { readFileSync } from "node:fs";
import { Hono } from "hono";
import type { Config } from "@di/shared";
import { DEFAULT_SERVER_HOST } from "@di/shared";
import type { Db } from "../store/db";
import { apiRoutes } from "./routes";
import type { SttTestPort, TtsTestPort } from "./routes";
import { sttProviderOf, ttsProviderOf } from "../voice/providers";
import { createTtsFromConfig } from "../voice/tts";
import { createSttFromConfig } from "../voice/stt";
import { createLlmFromConfig } from "../voice/llm";
import { embeddingsClientFromConfig } from "../rag/ingest";
import {
  configWithResolvedProviders,
  loadEffectiveProviderConfig,
} from "../config/resolve-provider-settings";
import { VOICE_WS_PATH_RE, tryUpgradeVoice, voiceWebSocketHandler } from "../voice/ws";
import { ACP_WS_PATH_RE, tryUpgradeAcp, acpWebSocketHandler } from "../acp/ws";
import { acpConfigured } from "../acp/bridge";
import type { VoiceDeps } from "../voice/ws";
import {
  inspectRequestSecurity,
  pathRequiresAuth,
  securityResponse,
  serverExposureError,
} from "../security";
import { runWithRequestId } from "../request-context";
import { logEvent } from "../log";

export interface AppDeps {
  config: Config;
  db: Db;
  testMode: boolean;
  /** Embedded web UI assets; omitted in dev when apps/web/ is served separately. */
  webAssets?: { root: string; path: string };
  /** Test injection for the voice WS loop (stub STT/TTS/LLM). */
  voiceDeps?: Pick<VoiceDeps, "loopFactory"> & {
    ttsTest?: () => TtsTestPort;
    sttTest?: () => SttTestPort;
  };
  /** Test seams for the headless agent loop behind REST text turns and inject-audio. */
  agentOverrides?: { llm?: import("../voice/llm").LlmPort; tts?: import("../voice/tts").TtsPort };
}

export async function createApp(deps: AppDeps): Promise<Hono> {
  const exposureError = serverExposureError(deps.config);
  if (exposureError) throw new Error(exposureError);

  const app = new Hono();
  // Host/Origin validation is the DNS-rebinding boundary. No-Origin and
  // same-origin requests pass without CORS headers; cross-origin browser dev
  // servers pass only when explicitly listed in server.dev_origins.
  app.use("*", async (c, next) => {
    const pathname = new URL(c.req.url).pathname;
    const inspection = inspectRequestSecurity(c.req.raw, deps.config, {
      requireAuth: c.req.method !== "OPTIONS" && pathRequiresAuth(pathname),
      allowQueryToken: VOICE_WS_PATH_RE.test(pathname) || ACP_WS_PATH_RE.test(pathname),
    });
    if (!inspection.ok) return securityResponse(inspection);

    const corsHeaders = () => {
      if (!inspection.corsOrigin) return;
      c.header("access-control-allow-origin", inspection.corsOrigin);
      c.header("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      c.header("access-control-allow-headers", "content-type, authorization");
      c.header("vary", "origin");
    };

    if (c.req.method === "OPTIONS") {
      corsHeaders();
      return c.body(null, 204);
    }
    // x-request-id: every response carries it; AppError.context.ref echoes it
    // so a pasted error leads straight to the request's log lines.
    const requestId = crypto.randomUUID();
    c.header("x-request-id", requestId);
    const startedAt = performance.now();
    await runWithRequestId(requestId, () => next());
    logEvent({
      event: "http.request",
      method: c.req.method,
      path: new URL(c.req.url).pathname,
      status: c.res.status,
      latency_ms: Math.round(performance.now() - startedAt),
    });
    corsHeaders();
  });

  app.route(
    "/v1",
    apiRoutes(deps.db, {
      testMode: deps.testMode,
      config: deps.config,
      agentOverrides: deps.agentOverrides,
      embeddings: embeddingsClientFromConfig(deps.config.embeddings),
      documents: deps.config.documents,
      logPath: deps.config.files.log_path,
      voiceModels: {
        dataDir: deps.config.files.data_dir,
        resolve: async () => {
          const providers = await loadEffectiveProviderConfig(deps.db, deps.config);
          const effective = configWithResolvedProviders(deps.config, providers);
          return {
            providers: {
              stt: sttProviderOf(effective.stt),
              tts: ttsProviderOf(effective.tts),
            },
            tts: deps.voiceDeps?.ttsTest ?? (() => createTtsFromConfig(effective)),
            stt: deps.voiceDeps?.sttTest ?? (() => createSttFromConfig(effective).stt),
          };
        },
      },
      reportLlmFactory: async () => {
        const providers = await loadEffectiveProviderConfig(deps.db, deps.config);
        return createLlmFromConfig(providers.llm);
      },
    }),
  );

  app.get("/v1/openapi.json", (c) => c.json(openApiSpec(deps.config)));

  app.get("/api/health", (c) =>
    c.json({ ok: true, testMode: deps.testMode, acp: acpConfigured(deps.config) }),
  );

  if (deps.webAssets) {
    const { serveStatic } = await import("@hono/node-server/serve-static");
    app.use(
      "*",
      serveStatic({
        root: deps.webAssets.root,
        rewriteRequestPath: (p) => (p === "/" ? "/index.html" : p),
      }),
    );
    // SPA fallback: any non-API GET serves the shell so deep links work.
    app.get("*", (c) => {
      const url = new URL(c.req.url);
      if (url.pathname.startsWith("/v1") || url.pathname.startsWith("/api")) return c.notFound();
      return c.html(readFileSync(`${deps.webAssets!.root}/index.html`, "utf8"));
    });
  }

  app.notFound((c) => c.json({ error: "not found", code: "not_found" }, 404));

  return app;
}

function openApiSpec(config: Config): Record<string, unknown> {
  return {
    openapi: "3.1.0",
    info: { title: "di API", version: "0.1.0" },
    servers: [{ url: `http://localhost:${config.server.port}` }],
    paths: {
      "/v1/sessions": {
        post: {
          summary: "Create an interview session",
          responses: { "201": { description: "Created" } },
        },
        get: {
          summary:
            "List session summaries, newest first. Query: persona, status, limit (default 50, max 200), cursor (opaque next_cursor). Returns {items, next_cursor}.",
          responses: { "200": { description: "OK" } },
        },
      },
      "/v1/sessions/delete": {
        post: {
          summary: "Bulk delete sessions (idempotent; missing ids reported)",
          responses: { "200": { description: "OK" } },
        },
      },
      "/v1/sessions/export": {
        post: {
          summary:
            "Export sessions + turns + reports as a versioned bundle. Body {ids?}; omitted = all sessions.",
          responses: { "200": { description: "OK" } },
        },
      },
      "/v1/health": {
        get: {
          summary:
            "Unauthenticated probe: db/llm/voice_models checks, recent AppError ring, metrics snapshot.",
          responses: { "200": { description: "OK" } },
        },
      },
      "/v1/audio/speech": {
        post: {
          summary:
            "OpenAI-compatible TTS: {model?, voice?, input, response_format?: 'wav'} -> audio/wav. Doubles as the agent test surface.",
          responses: {
            "200": { description: "WAV audio" },
            "400": { description: "Bad request" },
            "502": { description: "TTS failed" },
            "503": { description: "TTS not configured" },
          },
        },
      },
      "/v1/audio/transcriptions": {
        post: {
          summary:
            "OpenAI-compatible STT: multipart `file` or raw wav/L16 body -> {text}. Doubles as the agent test surface.",
          responses: {
            "200": { description: "OK" },
            "400": { description: "Bad audio" },
            "502": { description: "STT failed" },
            "503": { description: "STT not configured" },
          },
        },
      },
      "/v1/sessions/{id}/acp": {
        get: {
          summary:
            "ACP bridge WebSocket: user_turn text in, agent_chunk/user_transcript/agent_transcript out. Requires config.acp.",
          responses: {
            "101": { description: "WebSocket upgrade" },
            "404": { description: "Session not found" },
            "503": { description: "No ACP agent configured" },
          },
        },
      },
      "/v1/sessions/{id}": {
        get: {
          summary: "Get a session",
          responses: {
            "200": { description: "OK" },
            "404": { description: "Not found" },
          },
        },
      },
      "/v1/sessions/{id}/turns": {
        post: {
          summary: "Append a transcript turn",
          responses: { "201": { description: "Created" } },
        },
        get: {
          summary: "List turns",
          responses: { "200": { description: "OK" } },
        },
      },
      "/v1/sessions/{id}/events": {
        post: {
          summary: "Append a session event",
          responses: { "201": { description: "Created" } },
        },
      },
      "/v1/sessions/{id}/report": {
        post: {
          summary: "Generate the report via the configured LLM (idempotent)",
          responses: {
            "201": { description: "Generated" },
            "200": { description: "Existing report returned" },
            "404": { description: "Session not found" },
            "502": { description: "Generation failed" },
            "503": { description: "No report LLM configured" },
          },
        },
        put: {
          summary: "Store the report",
          responses: { "200": { description: "OK" } },
        },
        get: {
          summary: "Get the report",
          responses: {
            "200": { description: "OK" },
            "404": { description: "Not found" },
          },
        },
      },
      "/v1/relay": {
        post: {
          summary: "Relay a provider call (browser-mode provider bridge)",
          responses: {
            "200": { description: "Upstream response streamed through" },
            "400": { description: "Invalid or missing url query parameter" },
            "502": { description: "Upstream fetch failed" },
          },
        },
        get: {
          summary: "Relay a provider GET (e.g. /v1/models probe; browser-mode provider bridge)",
          responses: {
            "200": { description: "Upstream response streamed through" },
            "400": { description: "Invalid or missing url query parameter" },
            "502": { description: "Upstream fetch failed" },
          },
        },
      },
      "/v1/voice/models": {
        get: {
          summary: "Builtin voice model cache status",
          responses: { "200": { description: "OK" } },
        },
        delete: {
          summary: "Clear the builtin voice model cache",
          responses: { "200": { description: "OK" } },
        },
      },
      "/v1/voice/models/pull": {
        post: {
          summary: "Download builtin voice models (sha256-verified, idempotent)",
          responses: {
            "200": { description: "OK" },
            "400": { description: "No builtin providers configured" },
          },
        },
      },
    },
  };
}

/**
 * Serve the app on Bun with the voice WebSocket endpoint. Bun does not speak
 * Hono's upgradeWebSocket adapter, so /v1/sessions/:id/voice is upgraded
 * directly via server.upgrade() before falling through to app.fetch.
 */
export function serveApp(
  app: Hono,
  port: number,
  deps: { config: Config; db: Db; voiceDeps?: Pick<VoiceDeps, "loopFactory"> },
): ReturnType<typeof Bun.serve> {
  const exposureError = serverExposureError(deps.config);
  if (exposureError) throw new Error(exposureError);

  const ws = voiceWebSocketHandler({
    config: deps.config,
    db: deps.db,
    loopFactory: deps.voiceDeps?.loopFactory,
  });
  const acpWs = acpWebSocketHandler({ config: deps.config, db: deps.db });
  return Bun.serve({
    port,
    hostname: deps.config.server.host ?? DEFAULT_SERVER_HOST,
    // LLM-backed routes (e.g. report generation) can take minutes against
    // reasoning models; the default 10s idle kills them mid-request.
    idleTimeout: 255,
    websocket: {
      ...ws,
      // the ACP bridge handlers live on the same Bun.serve websocket slot;
      // routing between the two happens in fetch via the upgrade path
      open: async (wsock: never) => {
        const data = (wsock as { data: { acp?: boolean } }).data;
        if (data.acp) return acpWs.open(wsock);
        return ws.open(wsock);
      },
      message: async (wsock: never, message: string | Buffer | Uint8Array) => {
        const data = (wsock as { data: { acp?: boolean } }).data;
        if (data.acp) return acpWs.message(wsock, message);
        return ws.message(wsock, message);
      },
      close: (wsock: never) => {
        const data = (wsock as { data: { acp?: boolean } }).data;
        if (data.acp) return acpWs.close(wsock);
        return ws.close(wsock);
      },
    } as never,
    fetch: async (req, server) => {
      const pathname = new URL(req.url).pathname;
      const inspection = inspectRequestSecurity(req, deps.config, {
        requireAuth: req.method !== "OPTIONS" && pathRequiresAuth(pathname),
        allowQueryToken: VOICE_WS_PATH_RE.test(pathname) || ACP_WS_PATH_RE.test(pathname),
      });
      if (!inspection.ok) return securityResponse(inspection);
      const upgraded =
        (await tryUpgradeVoice(req, server as UpgradeServer, deps.db)) ??
        (await tryUpgradeAcp(req, server as UpgradeServer, deps.db, deps.config));
      return upgraded ?? app.fetch(req);
    },
  });
}

interface UpgradeServer {
  upgrade: (req: Request, opts: { data: unknown }) => boolean;
}
