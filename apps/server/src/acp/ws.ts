import type { Config } from "@di/shared";
import type { Db } from "../store/db";
import { AcpBridge, acpConfigured } from "./bridge.ts";
import type { AcpServerMessage } from "@di/shared/acp";

/** GET /v1/sessions/:id/acp — ACP bridge WebSocket path. */
export const ACP_WS_PATH_RE = /^\/v1\/sessions\/([0-9a-f-]{36})\/acp$/;

export interface AcpWsDeps {
  config: Config;
  db: Db;
  /** test seam: replace the spawned agent process. */
  agentFactory?: (spec: {
    command: string;
    args: string[];
    cwd?: string;
    env?: Record<string, string>;
  }) => import("./process.ts").AcpAgentProcess;
}

export interface AcpUpgradeServer {
  upgrade: (req: Request, opts: { data: unknown }) => boolean;
}

/**
 * Build the Bun.serve websocket handlers for the ACP bridge endpoint. One
 * connection maps to one ACP session on the held agent subprocess.
 */
export function acpWebSocketHandler(deps: AcpWsDeps) {
  return {
    async open(ws: Bun.ServerWebSocket<unknown> & { bridge?: AcpBridge }) {
      const { sessionId } = ws.data as { sessionId: string };
      const send = (msg: AcpServerMessage) => ws.send(JSON.stringify(msg));
      const bridge = new AcpBridge({
        config: deps.config,
        db: deps.db,
        sessionId,
        send,
        agentFactory: deps.agentFactory as never,
      });
      ws.bridge = bridge;
      send({ t: "status", state: "spawning" });
      try {
        await bridge.start();
      } catch (err) {
        console.error(`[acp] bridge start failed: ${err}`);
        send({
          t: "error",
          message: err instanceof Error ? err.message : String(err),
        });
        send({ t: "status", state: "error" });
      }
    },
    async message(
      ws: Bun.ServerWebSocket<unknown> & { bridge?: AcpBridge },
      message: string | Buffer | Uint8Array,
    ) {
      const bridge = ws.bridge;
      if (!bridge) return;
      if (typeof message !== "string") {
        bridge.handleMessage(JSON.stringify({ t: "error", message: "binary not supported" }));
        return;
      }
      try {
        await bridge.handleMessage(message);
      } catch (err) {
        console.warn(`[acp] bad message: ${err}`);
      }
    },
    close(ws: Bun.ServerWebSocket<unknown> & { bridge?: AcpBridge }) {
      ws.bridge?.close();
    },
  };
}

/**
 * Handle the ACP WS upgrade for a request, or null to fall through to the
 * Hono app. Unknown sessions 404 before the upgrade; a missing agent
 * config 503s.
 */
export async function tryUpgradeAcp(
  req: Request,
  server: AcpUpgradeServer,
  db: Db,
  config: Config,
): Promise<Response | null> {
  const url = new URL(req.url);
  const match = ACP_WS_PATH_RE.exec(url.pathname);
  if (!match) return null;
  const sessionId = match[1]!;
  if (!acpConfigured(config)) {
    return Response.json(
      { error: "no acp agent configured", code: "acp_not_configured" },
      { status: 503 },
    );
  }
  const session = await db
    .selectFrom("sessions")
    .select("id")
    .where("id", "=", sessionId)
    .executeTakeFirst();
  if (!session)
    return Response.json(
      { error: "session not found", code: "session_not_found" },
      { status: 404 },
    );
  if (server.upgrade(req, { data: { sessionId, acp: true } })) return null;
  return new Response("websocket upgrade failed", { status: 400 });
}
