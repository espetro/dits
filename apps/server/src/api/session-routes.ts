import { Hono } from "hono";
import * as v from "valibot";
import {
  APP_VERSION,
  BulkDeleteSessionsRequestSchema,
  BulkDeleteSessionsResponseSchema,
  CreateSessionRequestSchema,
  DEFAULT_SESSION_TOOLS,
  DocumentSchema,
  ExportBundleSchema,
  ExportSessionsRequestSchema,
  ReportSchema,
  SessionContextResponseSchema,
  SessionEventSchema,
  SessionListQuerySchema,
  SessionListResponseSchema,
  SessionSummarySchema,
  ToolStateSchema,
  TurnSchema,
  UpdateSessionRequestSchema,
} from "@di/shared";
import type { Config, SessionSummary } from "@di/shared";
import { vValidator } from "@hono/valibot-validator";
import type { Db } from "../store/db";
import { apiError } from "./errors";
import { deleteSession, deleteSessions } from "../store/reset";
import { retrieve } from "../rag/embeddings";
import {
  CapError,
  deleteDocument,
  ingestDocuments,
  listDocuments,
  loadVectors,
} from "../rag/ingest";
import { enqueueHeadlessUserTurn } from "../voice/headless";
import type { LlmPort } from "../voice/llm";
import type { TtsPort } from "../voice/tts";
import { recordEventMetrics } from "../metrics";
import { logEvent, safePayloadFields } from "../log";
import { decodeCursor, encodeCursor, SESSION_TERMINAL, toSession, toTurn } from "./session-rows";
import type { SessionRow } from "./session-rows";

const TurnInputSchema = v.omit(TurnSchema, ["session_id"]);

export interface SessionRoutesOptions {
  /** Resolve yaml+stored provider settings into an effective Config per request. */
  effectiveConfig: () => Promise<Config | undefined>;
  /** Test seams for the headless agent loop behind REST text turns. */
  agentOverrides?: { llm?: LlmPort; tts?: TtsPort };
  /** config.documents overrides for ingest caps/chunking/retrieval depth. */
  documents?: Config["documents"];
  /** embeddings client for ingest + context; absent = no_embeddings on query. */
  embeddings?: ReturnType<typeof import("../rag/ingest").embeddingsClientFromConfig>;
}

/**
 * Session-scoped /v1 routes: CRUD, paginated history list, bulk delete,
 * export, turns, events, tool state, documents and context.
 */
export function sessionRoutes(db: Db, opts: SessionRoutesOptions): Hono {
  const api = new Hono();

  api.post("/sessions", vValidator("json", CreateSessionRequestSchema), async (c) => {
    const body = c.req.valid("json");
    const session = {
      id: crypto.randomUUID(),
      title: body.title,
      mode: body.mode,
      created_at: new Date().toISOString(),
      status: "created",
      duration_min: body.duration_min,
      plan: null,
      prompt: body.prompt ?? null,
      tools: JSON.stringify(body.tools ?? DEFAULT_SESSION_TOOLS),
      persona: body.persona ?? null,
      tone: body.tone ?? null,
      started_at: null,
    };
    await db.insertInto("sessions").values(session).execute();
    logEvent({ event: "session.created", session_id: session.id, mode: body.mode });
    return c.json(toSession(session), 201, {
      Location: `/v1/sessions/${session.id}`,
    });
  });

  /**
   * History list: SessionSummary rows, newest first, keyset-paginated.
   * Filters: persona, status; limit defaults to 50 (max 200); cursor is the
   * opaque next_cursor from a previous page.
   */
  api.get("/sessions", async (c) => {
    const raw = {
      persona: c.req.query("persona") || undefined,
      status: c.req.query("status") || undefined,
      limit: c.req.query("limit") ? Number(c.req.query("limit")) : undefined,
      cursor: c.req.query("cursor") || undefined,
    };
    const parsed = v.safeParse(SessionListQuerySchema, raw);
    if (!parsed.success)
      return apiError(c, {
        status: 400,
        code: "bad_request",
        message: "invalid sessions query",
        diCode: "DI_BAD_REQUEST",
      });
    const { persona, status, cursor } = parsed.output;
    const limit = parsed.output.limit ?? 50;
    const cursorPos = cursor ? decodeCursor(cursor) : undefined;
    if (cursor && !cursorPos)
      return apiError(c, {
        status: 400,
        code: "bad_request",
        message: "invalid cursor",
        diCode: "DI_BAD_REQUEST",
      });

    let query = db
      .selectFrom("sessions")
      .selectAll()
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .limit(limit + 1);
    if (persona !== undefined) query = query.where("persona", "=", persona);
    if (status !== undefined) query = query.where("status", "=", status);
    if (cursorPos) {
      query = query.where((eb) =>
        eb.or([
          eb("created_at", "<", cursorPos.created_at),
          eb.and([eb("created_at", "=", cursorPos.created_at), eb("id", "<", cursorPos.id)]),
        ]),
      );
    }
    const rows = (await query.execute()) as SessionRow[];
    const page = rows.slice(0, limit);
    const hasMore = rows.length > limit;

    // Summary fields need reports + last-activity per session, and score_delta
    // needs every reported session for the same-persona comparison. The local
    // dataset is small; two bounded selects beat N+1 joins here.
    const pageIds = page.map((r) => r.id);
    const [reports, lastTurns, allSessions, allReports] = await Promise.all([
      pageIds.length === 0
        ? Promise.resolve(
            [] as { session_id: string; overall_score: number; generated_at: string }[],
          )
        : db
            .selectFrom("reports")
            .select(["session_id", "overall_score", "generated_at"])
            .where("session_id", "in", pageIds)
            .execute(),
      pageIds.length === 0
        ? Promise.resolve([] as { session_id: string; last_at: string | null }[])
        : db
            .selectFrom("turns")
            .select((eb) => ["session_id", eb.fn.max("created_at").as("last_at")])
            .where("session_id", "in", pageIds)
            .groupBy("session_id")
            .execute(),
      db.selectFrom("sessions").select(["id", "persona", "created_at"]).execute(),
      db.selectFrom("reports").select(["session_id", "overall_score"]).execute(),
    ]);

    const reportBySession = new Map(reports.map((r) => [r.session_id, r]));
    const lastTurnBySession = new Map(lastTurns.map((t) => [t.session_id, t.last_at]));

    // persona -> reported sessions sorted newest first, for delta lookup.
    const reportedByPersona = new Map<
      string,
      { created_at: string; id: string; score: number }[]
    >();
    const sessionById = new Map(allSessions.map((s) => [s.id, s]));
    for (const rep of allReports) {
      const s = sessionById.get(rep.session_id);
      if (!s?.persona) continue;
      const list = reportedByPersona.get(s.persona) ?? [];
      list.push({ created_at: s.created_at, id: s.id, score: rep.overall_score });
      reportedByPersona.set(s.persona, list);
    }
    for (const list of reportedByPersona.values()) {
      list.sort((a, b) =>
        a.created_at === b.created_at
          ? a.id < b.id
            ? 1
            : -1
          : a.created_at < b.created_at
            ? 1
            : -1,
      );
    }

    const now = Date.now();
    const items: SessionSummary[] = page.map((row) => {
      const report = reportBySession.get(row.id);
      const base = toSession(row);
      let durationActualS: number | undefined;
      if (row.started_at) {
        const endRef =
          lastTurnBySession.get(row.id) ??
          (SESSION_TERMINAL.has(row.status) ? report?.generated_at : undefined) ??
          (SESSION_TERMINAL.has(row.status) ? row.started_at : new Date(now).toISOString());
        durationActualS = Math.max(
          0,
          Math.round((Date.parse(endRef) - Date.parse(row.started_at)) / 1000),
        );
      }
      let scoreDelta: number | undefined;
      if (report && row.persona) {
        const list = reportedByPersona.get(row.persona) ?? [];
        const prev = list.find(
          (e) =>
            e.id !== row.id &&
            (e.created_at < row.created_at || (e.created_at === row.created_at && e.id < row.id)),
        );
        if (prev) scoreDelta = report.overall_score - prev.score;
      }
      return v.parse(SessionSummarySchema, {
        ...base,
        duration_actual_s: durationActualS,
        overall_score: report?.overall_score,
        score_delta: scoreDelta,
        has_report: report !== undefined,
      });
    });

    const response: { items: SessionSummary[]; next_cursor?: string } = { items };
    if (hasMore && page.length > 0) {
      const last = page[page.length - 1]!;
      response.next_cursor = encodeCursor(last);
    }
    return c.json(v.parse(SessionListResponseSchema, response));
  });

  api.get("/sessions/:id", async (c) => {
    const row = (await db
      .selectFrom("sessions")
      .selectAll()
      .where("id", "=", c.req.param("id"))
      .executeTakeFirst()) as SessionRow | undefined;
    if (!row) return apiError(c, { status: 404, code: "not_found", message: "session not found" });
    return c.json(toSession(row));
  });

  api.patch("/sessions/:id", vValidator("json", UpdateSessionRequestSchema), async (c) => {
    const id = c.req.param("id");
    const { status } = c.req.valid("json");
    const existing = (await db
      .selectFrom("sessions")
      .select(["status", "started_at"])
      .where("id", "=", id)
      .executeTakeFirst()) as { status: string; started_at: string | null } | undefined;
    if (!existing)
      return apiError(c, { status: 404, code: "not_found", message: "session not found" });
    const now = new Date().toISOString();
    const set: Record<string, string> = { status };
    // started_at marks the real begin of the interview; set once, on the
    // transition to interviewing (PATCH, voice WS connect, or first turn).
    if (status === "interviewing" && existing.started_at === null) set.started_at = now;
    const res = await db.updateTable("sessions").set(set).where("id", "=", id).executeTakeFirst();
    if (Number(res.numUpdatedRows) === 0)
      return apiError(c, { status: 404, code: "not_found", message: "session not found" });
    if (status === "interviewing" && existing.status !== "interviewing") {
      logEvent({ event: "session.started", session_id: id });
    }
    if (SESSION_TERMINAL.has(status) && !SESSION_TERMINAL.has(existing.status)) {
      logEvent({ event: "session.finished", session_id: id, status });
    }
    const row = (await db
      .selectFrom("sessions")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirst()) as SessionRow;
    return c.json(toSession(row));
  });

  api.delete("/sessions/:id", async (c) => {
    const ok = await deleteSession(db, c.req.param("id"));
    if (!ok) return apiError(c, { status: 404, code: "not_found", message: "session not found" });
    logEvent({ event: "session.deleted", session_id: c.req.param("id") });
    return c.body(null, 204);
  });

  /** Bulk delete: one transaction, idempotent over missing ids. */
  api.post("/sessions/delete", vValidator("json", BulkDeleteSessionsRequestSchema), async (c) => {
    const { ids } = c.req.valid("json");
    const { deleted, missing } = await deleteSessions(db, ids);
    logEvent({ event: "session.bulk_deleted", deleted, requested: ids.length });
    return c.json(v.parse(BulkDeleteSessionsResponseSchema, { deleted, missing }));
  });

  /**
   * Export bundle for agents: session + turns + report per session, no keys,
   * no provider config, no document bytes. ids omitted = all sessions.
   */
  api.post("/sessions/export", vValidator("json", ExportSessionsRequestSchema), async (c) => {
    const { ids } = c.req.valid("json");
    let sessionQuery = db.selectFrom("sessions").selectAll().orderBy("created_at", "asc");
    if (ids && ids.length > 0) sessionQuery = sessionQuery.where("id", "in", ids);
    const sessionRows = (await sessionQuery.execute()) as SessionRow[];
    const wanted = ids ? new Set(ids) : null;
    const sessions = sessionRows.filter((r) => !wanted || wanted.has(r.id));

    const entries = [];
    for (const row of sessions) {
      const [turnRows, reportRow] = await Promise.all([
        db
          .selectFrom("turns")
          .selectAll()
          .where("session_id", "=", row.id)
          .orderBy("seq")
          .execute(),
        db.selectFrom("reports").select("data").where("session_id", "=", row.id).executeTakeFirst(),
      ]);
      entries.push({
        session: toSession(row),
        turns: turnRows.map((t) => toTurn(t)),
        report: reportRow ? v.parse(ReportSchema, JSON.parse(reportRow.data)) : undefined,
      });
    }
    return c.json(
      v.parse(ExportBundleSchema, {
        version: 1,
        exported_at: new Date().toISOString(),
        app_version: APP_VERSION,
        sessions: entries,
      }),
    );
  });

  api.post("/sessions/:id/turns", vValidator("json", TurnInputSchema), async (c) => {
    const id = c.req.param("id");
    const body = c.req.valid("json");
    const session = (await db
      .selectFrom("sessions")
      .select(["id", "status", "started_at"])
      .where("id", "=", id)
      .executeTakeFirst()) as { id: string; status: string; started_at: string | null } | undefined;
    if (!session)
      return apiError(c, { status: 404, code: "not_found", message: "session not found" });
    // The server owns sequencing: concurrent writers (voice worker, text
    // input, tests) cannot agree on the next seq among themselves.
    const { max_seq } = await db
      .selectFrom("turns")
      .select((eb) => eb.fn.coalesce(eb.fn.max("seq"), eb.lit(-1)).as("max_seq"))
      .where("session_id", "=", id)
      .executeTakeFirstOrThrow();
    const turn = {
      ...body,
      session_id: id,
      seq: Number(max_seq) + 1,
      started_ms: body.started_ms ?? null,
      ended_ms: body.ended_ms ?? null,
    };
    await db.insertInto("turns").values(turn).execute();
    const persisted = toTurn(turn);
    logEvent({
      event: "turn.appended",
      session_id: id,
      speaker: body.speaker,
      source: body.source,
      seq: persisted.seq,
    });

    // A REST-posted user turn drives the same agent loop a voice utterance
    // does (F3 text-only path): transcript -> llm -> reply turn persisted.
    // Fire-and-forget; agents poll GET /turns or /v1/test/events for the reply.
    if (body.speaker === "user" && opts.effectiveConfig) {
      const replyStart = Date.now();
      void opts
        .effectiveConfig()
        .then((effective) => {
          if (!effective) return;
          return enqueueHeadlessUserTurn({
            config: effective,
            db,
            sessionId: id,
            text: body.text,
            source: body.source,
            excludeTurnId: persisted.id,
            replyStart,
            llm: opts.agentOverrides?.llm,
            tts: opts.agentOverrides?.tts,
          });
        })
        .catch((err) => {
          console.error(`[api] headless turn failed for ${id}: ${err}`);
          logEvent({ event: "agent.reply_failed", session_id: id, level: "error" });
        });
    }
    return c.json(persisted, 201);
  });

  api.get("/sessions/:id/turns", async (c) => {
    const rows = await db
      .selectFrom("turns")
      .selectAll()
      .where("session_id", "=", c.req.param("id"))
      .orderBy("seq")
      .execute();
    return c.json(rows.map((r) => toTurn(r)));
  });

  api.post("/sessions/:id/events", vValidator("json", SessionEventSchema), async (c) => {
    const evt = c.req.valid("json");
    recordEventMetrics(evt.type, evt.payload);
    logEvent({
      event: evt.type,
      session_id: evt.session_id,
      ...safePayloadFields(evt.payload),
    });
    await db
      .insertInto("events")
      .values({
        session_id: evt.session_id,
        type: evt.type,
        payload: evt.payload === undefined ? null : JSON.stringify(evt.payload),
        at: evt.at,
      })
      .execute();
    return c.json({ ok: true }, 201);
  });

  api.put("/sessions/:id/tools", vValidator("json", ToolStateSchema), async (c) => {
    const id = c.req.param("id");
    const body = c.req.valid("json");
    const session = await db
      .selectFrom("sessions")
      .select("id")
      .where("id", "=", id)
      .executeTakeFirst();
    if (!session)
      return apiError(c, { status: 404, code: "not_found", message: "session not found" });
    const now = new Date().toISOString();
    for (const [tool, state] of Object.entries(body)) {
      await db
        .insertInto("tool_states")
        .values({ session_id: id, tool, state, updated_at: now })
        .onConflict((oc) =>
          oc.columns(["session_id", "tool"]).doUpdateSet({ state, updated_at: now }),
        )
        .execute();
    }
    return c.json({ ok: true });
  });

  api.get("/sessions/:id/tools", async (c) => {
    const rows = await db
      .selectFrom("tool_states")
      .select(["tool", "state"])
      .where("session_id", "=", c.req.param("id"))
      .execute();
    const state: Record<string, string> = {};
    for (const r of rows) state[r.tool] = r.state;
    return c.json(state);
  });

  api.post("/sessions/:id/documents", async (c) => {
    const sessionId = c.req.param("id");
    const session = await db
      .selectFrom("sessions")
      .select("id")
      .where("id", "=", sessionId)
      .executeTakeFirst();
    if (!session)
      return apiError(c, { status: 404, code: "session_not_found", message: "session not found" });
    const form = await c.req.formData();
    const files: { name: string; bytes: Uint8Array }[] = [];
    for (const value of form.getAll("file")) {
      if (!(value instanceof File)) continue;
      files.push({
        name: value.name,
        bytes: new Uint8Array(await value.arrayBuffer()),
      });
    }
    if (files.length === 0)
      return apiError(c, {
        status: 400,
        code: "no_files",
        message: "no files uploaded (field: file)",
      });
    try {
      const docs = await ingestDocuments(db, sessionId, files, {
        embeddings: opts.embeddings,
        documents: opts.documents,
      });
      return c.json({ documents: docs.map((d) => v.parse(DocumentSchema, d)) }, 201);
    } catch (err) {
      if (err instanceof CapError)
        return apiError(c, { status: err.status, code: err.code, message: err.message });
      throw err;
    }
  });

  api.get("/sessions/:id/documents", async (c) => {
    const docs = await listDocuments(db, c.req.param("id"));
    return c.json({ documents: docs });
  });

  api.delete("/sessions/:id/documents/:docId", async (c) => {
    const ok = await deleteDocument(db, c.req.param("id"), c.req.param("docId"));
    return ok
      ? c.body(null, 204)
      : apiError(c, { status: 404, code: "document_not_found", message: "document not found" });
  });

  api.get("/sessions/:id/context", async (c) => {
    const sessionId = c.req.param("id");
    const session = await db
      .selectFrom("sessions")
      .select("id")
      .where("id", "=", sessionId)
      .executeTakeFirst();
    if (!session)
      return apiError(c, { status: 404, code: "session_not_found", message: "session not found" });
    const query = c.req.query("query") ?? "";
    const topK = opts.documents?.context_top_k ?? 8;
    const rows = await loadVectors(db, sessionId);
    if (!query || rows.length === 0) {
      const chunks = rows.slice(0, topK).map((r) => ({
        document_id: r.document_id,
        document_name: r.document_name,
        seq: r.seq,
        text: r.text,
        score: 0,
      }));
      return c.json(v.parse(SessionContextResponseSchema, { chunks }));
    }
    if (!opts.embeddings)
      return apiError(c, {
        status: 503,
        code: "no_embeddings",
        message: "no embeddings provider configured",
      });
    const [queryVec] = await opts.embeddings.embed([query]);
    const chunks = retrieve(queryVec!, rows, topK);
    return c.json(v.parse(SessionContextResponseSchema, { chunks }));
  });

  return api;
}
