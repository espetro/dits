import { Hono } from "hono";
import { vValidator } from "@hono/valibot-validator";
import * as v from "valibot";
import type { Config, Report } from "@di/shared";
import type { Db } from "../store/db";
import { deleteAllData } from "../store/reset";
import { VoiceLoop } from "../voice/loop";
import { decodeWav, resamplePcm16 } from "../voice/stt";
import { AUDIO_HEADER_BYTES, CAPTURE_SAMPLE_RATE } from "@di/shared/voice";
import {
  configWithResolvedProviders,
  loadEffectiveProviderConfig,
} from "../config/resolve-provider-settings";
import type { LlmPort } from "../voice/llm";
import type { TtsPort } from "../voice/tts";

/** Voice pipeline stages, in the order the WS voice loop emits them. */
const PIPELINE_STAGES = new Set([
  "agent.started",
  "vad.speech_ended",
  "stt.request",
  "stt.result",
  "stt.failed",
  "llm.request",
  "llm.result",
  "tts.request",
  "tts.result",
  "tts.failed",
]);
const TERMINAL_STAGE = "tts.result";

/**
 * Derive where a session's voice pipeline last progressed, from the ordered
 * list of pipeline-stage event types (already filtered to PIPELINE_STAGES,
 * in event-id/arrival order — not deduped or reordered). null means the
 * chain reached its terminal stage, or never started.
 */
export function deriveStalledAt(stageTypes: readonly string[]): string | null {
  const last = stageTypes[stageTypes.length - 1];
  return last === undefined || last === TERMINAL_STAGE ? null : last;
}

const SeedRequestSchema = v.object({
  /** sessions to create (default 3, max 25) */
  count: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(25))),
  persona: v.optional(v.string()),
  tone: v.optional(v.picklist(["warm", "direct", "adversarial"])),
  /** attach a deterministic report to each seeded session (default true) */
  reported: v.optional(v.boolean()),
  /** turns per session (default 4) */
  turns: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(50))),
});

function seededReport(sessionId: string, score: number): Report {
  return {
    session_id: sessionId,
    overall_score: score,
    coverage_pct: 80,
    competencies: [
      {
        name: "seeded competency",
        score,
        evidence: [{ quote: "seeded answer", turn_seq: 0, verdict: "worked" }],
      },
    ],
    model_answers: [],
    generated_at: new Date().toISOString(),
  };
}

export interface TestRoutesOptions {
  /** base config; inject-audio resolves effective providers from it + db settings. */
  config?: Config;
  /** test seams forwarded to the inject-audio voice loop. */
  agentOverrides?: { llm?: LlmPort; tts?: TtsPort };
}

/**
 * Debug routes, mounted only when DI_TEST_MODE=1.
 * Agents drive the app by URL and assert against these endpoints instead of DOM scraping.
 */
export function testRoutes(db: Db, opts: TestRoutesOptions = {}): Hono {
  const t = new Hono();

  // Serialized server state (sessions, reports) for fetch-based assertions.
  t.get("/state", async (c) => {
    const sessions = await db.selectFrom("sessions").selectAll().execute();
    const reports = await db.selectFrom("reports").selectAll().execute();
    return c.json({
      sessions,
      reports: reports.map((r) => ({
        session_id: r.session_id,
        data: JSON.parse(r.data),
      })),
    });
  });

  // Session event log (worker lifecycle, agent turns) for assertions.
  t.get("/events", async (c) => {
    const sessionId = c.req.query("session_id");
    let q = db.selectFrom("events").selectAll().orderBy("id");
    if (sessionId) q = q.where("session_id", "=", sessionId);
    const events = await q.execute();
    return c.json(
      events.map((e) => ({
        session_id: e.session_id,
        type: e.type,
        payload: e.payload === null ? undefined : JSON.parse(e.payload),
        at: e.at,
      })),
    );
  });

  // Probe that test mode is actually on; inert binary 404s this route.
  t.get("/ping", (c) => c.json({ testMode: true }));

  // Ordered voice pipeline dataflow view for a single session: which stages
  // fired and where the chain last progressed. One curl instead of grepping
  // .di/logs/ for the worker's per-stage events.
  t.get("/pipeline/:sessionId", async (c) => {
    const sessionId = c.req.param("sessionId");
    const events = await db
      .selectFrom("events")
      .selectAll()
      .where("session_id", "=", sessionId)
      .orderBy("id")
      .execute();
    const stages = events
      .filter((e) => PIPELINE_STAGES.has(e.type))
      .map((e) => ({
        stage: e.type,
        payload: e.payload === null ? undefined : JSON.parse(e.payload),
        at: e.at,
      }));
    return c.json({
      session_id: sessionId,
      stages,
      stalled_at: deriveStalledAt(stages.map((s) => s.stage)),
    });
  });

  /**
   * Deterministic seed: N sessions with persona/tone, turns and optional
   * reports so history screens and delta math have data without a browser.
   */
  t.post("/seed", vValidator("json", SeedRequestSchema), async (c) => {
    const body = c.req.valid("json");
    const count = body.count ?? 3;
    const turnCount = body.turns ?? 4;
    const reported = body.reported ?? true;
    const ids: string[] = [];
    const base = Date.now();
    for (let i = 0; i < count; i++) {
      const id = crypto.randomUUID();
      ids.push(id);
      const created = new Date(base - i * 3_600_000).toISOString();
      const started = new Date(base - i * 3_600_000 + 60_000).toISOString();
      const score = 5 + ((i * 7) % 5);
      await db
        .insertInto("sessions")
        .values({
          id,
          title: `seed-${i + 1}`,
          mode: "interview",
          created_at: created,
          status: reported ? "reported" : "finished",
          duration_min: 20,
          plan: null,
          prompt: null,
          tools: "{}",
          persona: body.persona ?? "seed-persona",
          tone: body.tone ?? null,
          started_at: started,
        })
        .execute();
      for (let s = 0; s < turnCount; s++) {
        await db
          .insertInto("turns")
          .values({
            id: crypto.randomUUID(),
            session_id: id,
            seq: s,
            speaker: s % 2 === 0 ? "user" : "agent",
            text: `seeded turn ${s}`,
            created_at: new Date(Date.parse(started) + s * 30_000).toISOString(),
            source: "text",
            started_ms: s * 30_000,
            ended_ms: s * 30_000 + 5_000,
          })
          .execute();
      }
      if (reported) {
        const report = seededReport(id, score);
        await db
          .insertInto("reports")
          .values({
            session_id: id,
            overall_score: report.overall_score,
            coverage_pct: report.coverage_pct,
            data: JSON.stringify(report),
            generated_at: report.generated_at,
          })
          .execute();
      }
    }
    return c.json({ ok: true, ids }, 201);
  });

  /** Wipe all interview data (same semantics as DELETE /v1/data, POST-shaped). */
  t.post("/reset", async (c) => {
    const sessions = await deleteAllData(db);
    return c.json({ ok: true, sessions });
  });

  /**
   * Canned-turn injector: feed a wav into the server-side STT stage exactly
   * as live capture would arrive, emitting the same stt/llm/tts events and
   * persisting the same turns — everything downstream of the mic, no audio
   * device required. Body: raw wav, or JSON {audio_base64}.
   */
  t.post("/inject-audio/:sessionId", async (c) => {
    const sessionId = c.req.param("sessionId");
    const session = await db
      .selectFrom("sessions")
      .select("id")
      .where("id", "=", sessionId)
      .executeTakeFirst();
    if (!session) return c.json({ error: "session not found", code: "not_found" }, 404);
    if (!opts.config) return c.json({ error: "inject-audio needs config", code: "no_config" }, 503);

    const contentType = (c.req.header("content-type") ?? "").toLowerCase();
    let wavBytes: Uint8Array;
    if (contentType.includes("application/json")) {
      const body = (await c.req.json().catch(() => ({}))) as { audio_base64?: unknown };
      if (typeof body.audio_base64 !== "string" || body.audio_base64 === "") {
        return c.json({ error: "audio_base64 required", code: "bad_audio" }, 400);
      }
      wavBytes = new Uint8Array(Buffer.from(body.audio_base64, "base64"));
    } else {
      wavBytes = new Uint8Array(await c.req.arrayBuffer());
    }
    if (wavBytes.byteLength === 0)
      return c.json({ error: "audio required", code: "bad_audio" }, 400);

    let pcm: Uint8Array;
    try {
      const wav = decodeWav(wavBytes);
      pcm = resamplePcm16(wav.data, wav.sampleRate, CAPTURE_SAMPLE_RATE);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err), code: "bad_audio" },
        400,
      );
    }
    if (pcm.byteLength === 0) return c.json({ error: "audio too short", code: "bad_audio" }, 400);

    const providers = await loadEffectiveProviderConfig(db, opts.config);
    const effective = configWithResolvedProviders(opts.config, providers);
    const loop = new VoiceLoop({
      sessionId,
      config: effective,
      db,
      send: () => undefined,
      sendBinary: () => undefined,
      kickoffMs: 0,
      llm: opts.agentOverrides?.llm,
      tts: opts.agentOverrides?.tts,
    });
    await loop.start();
    try {
      // frame the utterance exactly like the WS binary path (4-byte BE seq +
      // pcm16le mono 16k, already at CAPTURE_SAMPLE_RATE after resample)
      const frame = new Uint8Array(AUDIO_HEADER_BYTES + pcm.length);
      new DataView(frame.buffer).setUint32(0, 0, false);
      frame.set(pcm, AUDIO_HEADER_BYTES);
      await loop.handleMessage({ t: "binary", data: frame });
      await loop.handleMessage({ t: "utterance_end" });
    } finally {
      loop.close();
    }
    const lastUser = await db
      .selectFrom("turns")
      .select("text")
      .where("session_id", "=", sessionId)
      .where("speaker", "=", "user")
      .orderBy("seq", "desc")
      .executeTakeFirst();
    return c.json({ ok: true, transcript: lastUser?.text ?? "" });
  });

  // End-to-end storage round trip: create session, post a turn, read it back.
  t.get("/smoke", async (c) => {
    const start = performance.now();
    try {
      const session = {
        id: crypto.randomUUID(),
        title: `smoke-${Date.now()}`,
        mode: "interview" as const,
        created_at: new Date().toISOString(),
        status: "created" as const,
        duration_min: 5,
        plan: null,
        tools: "{}",
        persona: null,
        tone: null,
        started_at: null,
      };
      await db.insertInto("sessions").values(session).execute();

      const turn = {
        id: crypto.randomUUID(),
        session_id: session.id,
        speaker: "user" as const,
        text: "smoke test turn",
        created_at: new Date().toISOString(),
        source: "text" as const,
        started_ms: null,
        ended_ms: null,
      };
      await db
        .insertInto("turns")
        .values({ ...turn, seq: 0 })
        .execute();

      const persisted = await db
        .selectFrom("turns")
        .selectAll()
        .where("session_id", "=", session.id)
        .execute();
      if (persisted.length !== 1 || persisted[0]?.id !== turn.id) {
        throw new Error("turn did not persist");
      }

      return c.json({
        ok: true,
        latency_ms: Math.round(performance.now() - start),
        session_id: session.id,
      });
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  return t;
}
