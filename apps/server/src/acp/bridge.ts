import * as v from "valibot";
import type { Config, Turn } from "@di/shared";
import { AcpClientMessageSchema } from "@di/shared/acp";
import type { AcpClientMessage, AcpServerMessage } from "@di/shared/acp";
import type { Db } from "../store/db";
import { persistTurn } from "../voice/persist-turn.ts";
import { recordEventMetrics } from "../metrics.ts";
import { logEvent, safePayloadFields } from "../log.ts";
import { AcpAgentError, AcpAgentProcess } from "./process.ts";
import type { AcpAgentSpec } from "./process.ts";

/**
 * Per-connection ACP bridge loop: the browser sends finished user utterances
 * ({t:"user_turn"}); the bridge persists the user turn, forwards the text to
 * the held ACP agent session, streams agent_message_chunk deltas back, then
 * persists and emits the agent turn. No audio ever touches this path.
 *
 * The agent subprocess is shared per di session (not per socket): a reconnect
 * re-attaches to the same ACP session and the conversation state survives.
 */

/** Per-turn options: the scenario kickoff is not a user turn. */
export interface AcpTurnOptions {
  /** the prompt is the scenario brief, not a user utterance: no user turn row. */
  skipUserTurn?: boolean;
}

export interface AcpBridgeDeps {
  config: Config;
  db: Db;
  sessionId: string;
  send: (msg: AcpServerMessage) => void;
  /** test seam: replace the spawned agent process. */
  agentFactory?: (spec: AcpAgentSpec) => AcpAgentProcess;
}

/** Shared per di session: survives socket reconnects. */
const agents = new Map<string, AcpAgentProcess>();

/** Test seam: drop all held agents (bridge tests call this in afterEach). */
export function disposeAllAcpAgents(): void {
  for (const agent of agents.values()) agent.dispose();
  agents.clear();
}

function specFromConfig(config: Config): AcpAgentSpec {
  const acp = config.acp;
  if (!acp) throw new AcpAgentError("no acp agent configured");
  return {
    command: acp.command,
    args: acp.args,
    cwd: acp.cwd,
    env: acp.env,
  };
}

export function acpConfigured(config: Config): boolean {
  return config.acp !== undefined;
}

export class AcpBridge {
  private readonly send: (msg: AcpServerMessage) => void;
  private readonly agent: AcpAgentProcess;
  private busy = false;
  /** serialized turns: user_turn while a prompt is in flight is rejected. */
  private turnLock: Promise<void> = Promise.resolve();
  /** the agent spawn/start promise; turns wait on it. */
  private ready: Promise<void> | undefined;
  private closed = false;
  private abort: AbortController | undefined;
  private sessionStartMs: number | undefined;
  private replyStart: number | undefined;

  constructor(private readonly deps: AcpBridgeDeps) {
    this.send = deps.send;
    const existing = agents.get(deps.sessionId);
    this.agent =
      existing ??
      deps.agentFactory?.(specFromConfig(deps.config)) ??
      new AcpAgentProcess(specFromConfig(deps.config));
    agents.set(deps.sessionId, this.agent);
  }

  /** Spawn/attach the agent and mark ready. Called on WS open. */
  async start(): Promise<void> {
    // The client may send its first turn before the agent finished spawning
    // (the ws opens first). Turns wait on this promise instead of failing.
    this.ready = this.startAgent();
    await this.ready;
  }

  private async startAgent(): Promise<void> {
    const session = await this.deps.db
      .selectFrom("sessions")
      .selectAll()
      .where("id", "=", this.deps.sessionId)
      .executeTakeFirst();
    if (!session) throw new AcpAgentError("session not found");
    this.sessionStartMs = Date.parse(session.started_at ?? session.created_at);
    if (session.status === "created") {
      const now = new Date().toISOString();
      await this.deps.db
        .updateTable("sessions")
        .set({ status: "interviewing", started_at: now })
        .where("id", "=", this.deps.sessionId)
        .execute();
      this.sessionStartMs = Date.parse(now);
    }
    try {
      await this.agent.start();
    } catch (err) {
      agents.delete(this.deps.sessionId);
      throw err;
    }
    this.send({ t: "status", state: "ready", agent: this.agent.agentName });
    // Fresh session: hand the agent its scenario and let it open the
    // conversation. Reconnects skip this (turns already persisted).
    const turnCount = await this.deps.db
      .selectFrom("turns")
      .select((eb) => eb.fn.count<number>("id").as("n"))
      .where("session_id", "=", this.deps.sessionId)
      .executeTakeFirstOrThrow();
    if (Number(turnCount.n) === 0 && session.prompt) {
      // through the same lock as user turns: the ACP session takes one
      // prompt at a time.
      await this.turnLock.then(() => this.runTurn(session.prompt!, { skipUserTurn: true }));
    }
  }

  async handleMessage(raw: string): Promise<void> {
    let msg: AcpClientMessage;
    try {
      msg = v.parse(AcpClientMessageSchema, JSON.parse(raw));
    } catch {
      this.send({ t: "error", message: "bad message" });
      return;
    }
    if (msg.t === "cancel") {
      this.agent.cancel();
      return;
    }
    if (this.busy) {
      this.send({ t: "error", message: "a turn is already in flight" });
      return;
    }
    this.busy = true;
    const run = this.turnLock
      .then(() => this.ready ?? Promise.resolve())
      .then(() => this.runTurn(msg.text, {}));
    this.turnLock = run.catch(() => undefined);
    await run;
    this.busy = false;
  }

  private async runTurn(text: string, options: AcpTurnOptions): Promise<void> {
    const replyStart = Date.now();
    this.replyStart = replyStart;
    let full = "";
    try {
      this.send({ t: "status", state: "busy" });
      if (!options.skipUserTurn) {
        const userTurn = await persistTurn(this.deps.db, this.deps.sessionId, "user", text, {
          source: "voice",
          span: { start: replyStart, end: Date.now() },
          sessionStartMs: this.validStartMs(),
          postEvent: (type, payload) => this.postEvent(type, payload),
        });
        this.send({ t: "user_transcript", turn: userTurn });
        await this.postEvent("acp.turn.started", { seq: userTurn.seq });
      } else {
        await this.postEvent("acp.turn.started", { seq: -1 });
      }

      const result = await this.agent.prompt(text, (chunk) => {
        full += chunk;
        this.send({ t: "agent_chunk", text: chunk });
      });

      if (full.trim().length > 0) {
        const agentTurn: Turn = await persistTurn(
          this.deps.db,
          this.deps.sessionId,
          "agent",
          full,
          {
            source: "voice",
            span: { start: replyStart, end: Date.now() },
            sessionStartMs: this.validStartMs(),
            postEvent: (type, payload) => this.postEvent(type, payload),
          },
        );
        this.send({
          t: "agent_transcript",
          turn: agentTurn,
          stop_reason: result?.stopReason,
        });
      }
      await this.postEvent("acp.turn.finished", { stop_reason: result?.stopReason });
      this.send({ t: "status", state: "ready", agent: this.agent.agentName });
    } catch (err) {
      recordEventMetrics("acp.turn.failed", undefined);
      logEvent({
        event: "acp.turn.failed",
        level: "error",
        session_id: this.deps.sessionId,
      });
      const message =
        err instanceof AcpAgentError
          ? err.message
          : err instanceof Error
            ? err.message
            : String(err);
      this.send({ t: "error", message });
      this.send({ t: "status", state: "error", message });
    }
  }

  private validStartMs(): number | undefined {
    return this.sessionStartMs !== undefined && !Number.isNaN(this.sessionStartMs)
      ? this.sessionStartMs
      : undefined;
  }

  private async postEvent(type: string, payload?: unknown): Promise<void> {
    recordEventMetrics(type, payload);
    logEvent({ event: type, session_id: this.deps.sessionId, ...safePayloadFields(payload) });
    await this.deps.db
      .insertInto("events")
      .values({
        session_id: this.deps.sessionId,
        type,
        payload: payload === undefined ? null : JSON.stringify(payload),
        at: new Date().toISOString(),
      })
      .execute();
  }

  /** Socket dropped: the agent subprocess stays alive for reconnects. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.abort?.abort();
    this.send({ t: "status", state: "closed" });
  }
}
