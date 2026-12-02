import type { Config, VoiceServerMessage } from "@di/shared";
import { voiceToolsFor } from "@di/shared";
import type { Db } from "../store/db";
import { createLlmFromConfig } from "./llm/index.ts";
import type { LlmMessage, LlmPort } from "./llm/index.ts";
import type { TtsPort } from "./tts/index.ts";
import { MAX_TOOL_OUTPUT, ToolExecutor, parseToolsColumn } from "./tools.ts";
import { persistTurn } from "./persist-turn.ts";
import { TurnRunner } from "./turn-runner.ts";
import { startTurnMetrics } from "./metrics.ts";
import { recordEventMetrics } from "../metrics.ts";
import { logEvent, safePayloadFields } from "../log.ts";

/**
 * Headless replies synthesize no audio: REST-posted turns have no WS consumer,
 * so TTS would burn a worker per turn for bytes nobody plays. The transcript
 * (the part agents assert on) is identical to the voice path.
 */
export const NULL_TTS: TtsPort = {
  synthesizeToPcm: () => Promise.resolve(new Uint8Array(0)),
};

const noopSend = (_msg: VoiceServerMessage) => undefined;
const noopSendBinary = (_data: Uint8Array) => undefined;

export interface HeadlessTurnDeps {
  /** effective config (yaml + stored provider settings already resolved). */
  config: Config;
  db: Db;
  sessionId: string;
  text: string;
  source: "voice" | "text";
  /** user turn already persisted by the caller; excluded from the history seed. */
  excludeTurnId?: string;
  /** epoch ms when the reply pipeline started (defaults to now). */
  replyStart?: number;
  /** test seams */
  llm?: LlmPort;
  tts?: TtsPort;
  send?: (msg: VoiceServerMessage) => void;
}

/**
 * Run one agent reply for a REST-posted user turn: same TurnRunner the WS
 * loop uses, seeded from persisted turns, with no socket attached. The agent
 * turn lands in the turns table like any other; capture `send` to observe
 * the transcript messages in tests.
 */
export async function runHeadlessUserTurn(deps: HeadlessTurnDeps): Promise<void> {
  const { db, sessionId } = deps;
  const session = await db
    .selectFrom("sessions")
    .selectAll()
    .where("id", "=", sessionId)
    .executeTakeFirst();
  if (!session || (session.status !== "created" && session.status !== "interviewing")) {
    return;
  }
  // A REST-posted user turn is the interview starting for text-driven
  // sessions: same created -> interviewing + started_at transition the WS
  // connect performs.
  if (session.status === "created") {
    const now = new Date().toISOString();
    await db
      .updateTable("sessions")
      .set({ status: "interviewing", started_at: now })
      .where("id", "=", sessionId)
      .execute();
    session.status = "interviewing";
    session.started_at = now;
  }

  const send = deps.send ?? noopSend;
  const postEvent = async (type: string, payload?: unknown) => {
    recordEventMetrics(type, payload);
    logEvent({ event: type, session_id: sessionId, ...safePayloadFields(payload) });
    await db
      .insertInto("events")
      .values({
        session_id: sessionId,
        type,
        payload: payload === undefined ? null : JSON.stringify(payload),
        at: new Date().toISOString(),
      })
      .execute();
  };
  const events = {
    postEvent: (_sid: string, type: string, payload?: unknown) => postEvent(type, payload),
  };

  const llm = deps.llm ?? createLlmFromConfig(deps.config.llm, { events, sessionId });
  const tts = deps.tts ?? NULL_TTS;
  const sessionStartMs = Date.parse(session.started_at ?? session.created_at);

  const runner = new TurnRunner({
    llm,
    tts,
    tools: new ToolExecutor({
      sessionId,
      db,
      send,
      postEvent: events.postEvent,
      getCtx: () => runner.ctx,
      maxToolOutput: deps.config.voice?.max_tool_output ?? MAX_TOOL_OUTPUT,
    }),
    send,
    sendBinary: noopSendBinary,
    persistTurn: (speaker, text, source, span) =>
      persistTurn(db, sessionId, speaker, text, {
        source,
        span,
        sessionStartMs: Number.isNaN(sessionStartMs) ? undefined : sessionStartMs,
        postEvent: (type, payload) => postEvent(type, payload),
      }),
  });
  runner.ctx = {
    mode: session.mode,
    title: session.title,
    plan: session.plan ?? undefined,
    prompt: session.prompt ?? undefined,
  };
  runner.voiceTools = voiceToolsFor(parseToolsColumn(session.tools));

  const priorTurns = await db
    .selectFrom("turns")
    .select(["id", "speaker", "text"])
    .where("session_id", "=", sessionId)
    .orderBy("seq")
    .execute();
  runner.history.push(
    ...priorTurns
      .filter((t) => t.id !== deps.excludeTurnId)
      .map((t): LlmMessage => ({
        role: t.speaker === "user" ? "user" : "assistant",
        content: t.text,
      })),
  );

  const metrics = startTurnMetrics(deps.replyStart ?? Date.now(), 0);
  await runner.runAgentReply(deps.text, deps.source, new AbortController().signal, metrics, {
    persistUser: false,
    replyStart: deps.replyStart,
  });
}

/** Per-session serialization: REST turns must not interleave seq/history. */
const queues = new Map<string, Promise<void>>();

/**
 * Enqueue a headless agent reply for a REST-posted user turn. Fire-and-forget
 * safe: the returned promise rejects on failure but the queue always advances.
 */
export function enqueueHeadlessUserTurn(deps: HeadlessTurnDeps): Promise<void> {
  const prev = queues.get(deps.sessionId) ?? Promise.resolve();
  const run = prev.then(() => runHeadlessUserTurn(deps));
  queues.set(
    deps.sessionId,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run.then(() => undefined);
}
