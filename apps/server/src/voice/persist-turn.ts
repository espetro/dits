import type { Turn } from "@di/shared";
import type { Db } from "../store/db";

/** Epoch-ms span of a turn's speech/reply window; converted to session offsets on write. */
export interface TurnSpan {
  start: number;
  end: number;
}

export interface PersistTurnOptions {
  source?: "voice" | "text";
  span?: TurnSpan;
  /** epoch ms the session started (started_at ?? created_at); offsets clamp at 0. */
  sessionStartMs?: number;
  postEvent?: (type: string, payload?: unknown) => Promise<void>;
}

/**
 * The one seq-assignment + insert path for transcript turns. Concurrent
 * writers (voice loop, REST text turns, test injectors) cannot agree on the
 * next seq among themselves, so every writer goes through here.
 */
export async function persistTurn(
  db: Db,
  sessionId: string,
  speaker: "user" | "agent",
  text: string,
  opts: PersistTurnOptions = {},
): Promise<Turn> {
  const { max_seq } = await db
    .selectFrom("turns")
    .select((eb) => eb.fn.coalesce(eb.fn.max("seq"), eb.lit(-1)).as("max_seq"))
    .where("session_id", "=", sessionId)
    .executeTakeFirstOrThrow();
  const offset = (t: number) =>
    opts.sessionStartMs === undefined
      ? undefined
      : Math.max(0, Math.round(t - opts.sessionStartMs));
  const startedMs = opts.span ? offset(opts.span.start) : undefined;
  const endedMs = opts.span ? offset(opts.span.end) : undefined;
  const turn: Turn = {
    id: crypto.randomUUID(),
    session_id: sessionId,
    seq: Number(max_seq) + 1,
    speaker,
    text,
    created_at: new Date().toISOString(),
    source: opts.source ?? "voice",
    started_ms: startedMs,
    ended_ms: endedMs,
  };
  await db
    .insertInto("turns")
    .values({
      ...turn,
      started_ms: startedMs ?? null,
      ended_ms: endedMs ?? null,
    })
    .execute();
  await opts.postEvent?.("turn.persisted", {
    speaker,
    seq: turn.seq,
    source: turn.source,
    started_ms: turn.started_ms,
    ended_ms: turn.ended_ms,
  });
  return turn;
}
