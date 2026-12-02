import { describe, expect, it } from "vitest";
import * as v from "valibot";
import {
  BulkDeleteSessionsRequestSchema,
  BulkDeleteSessionsResponseSchema,
  CreateSessionRequestSchema,
  ExportSessionsRequestSchema,
  SessionListQuerySchema,
  SessionListResponseSchema,
  SessionSchema,
  SessionSummarySchema,
  TurnSchema,
} from "./session";
import { ExportBundleSchema } from "./export-bundle";
import { HealthResponseSchema } from "./health";
import { SpeechRequestSchema, TranscriptionResponseSchema } from "./audio";

const session = {
  id: "123e4567-e89b-42d3-a456-426614174000",
  title: "backend interview",
  mode: "interview",
  created_at: "2026-12-01T10:00:00.000Z",
  status: "reported",
  duration_min: 30,
};

describe("session contract additions", () => {
  it("session accepts persona, tone and started_at", () => {
    const r = v.safeParse(SessionSchema, {
      ...session,
      persona: "sre",
      tone: "adversarial",
      started_at: "2026-12-01T10:01:00.000Z",
    });
    expect(r.success).toBe(true);
  });

  it("create request accepts persona and tone", () => {
    const r = v.safeParse(CreateSessionRequestSchema, {
      title: "t",
      mode: "coach",
      duration_min: 10,
      persona: "pm",
      tone: "warm",
    });
    expect(r.success).toBe(true);
  });

  it("turn accepts timing offsets", () => {
    const r = v.safeParse(TurnSchema, {
      id: "123e4567-e89b-42d3-a456-426614174001",
      session_id: session.id,
      seq: 0,
      speaker: "user",
      text: "hi",
      created_at: "2026-12-01T10:02:00.000Z",
      source: "voice",
      started_ms: 1000,
      ended_ms: 4200,
    });
    expect(r.success).toBe(true);
  });

  it("summary row carries report fields", () => {
    const r = v.safeParse(SessionSummarySchema, {
      ...session,
      has_report: true,
      overall_score: 7.5,
      score_delta: 0.5,
      duration_actual_s: 1830,
    });
    expect(r.success).toBe(true);
  });

  it("list query coerces parsed params", () => {
    expect(
      v.safeParse(SessionListQuerySchema, {
        persona: "sre",
        status: "interviewing",
        limit: 50,
        cursor: "abc",
      }).success,
    ).toBe(true);
    expect(v.safeParse(SessionListQuerySchema, { limit: 500 }).success).toBe(false);
    expect(v.safeParse(SessionListQuerySchema, { status: "bogus" }).success).toBe(false);
  });

  it("list response is an items envelope", () => {
    const r = v.safeParse(SessionListResponseSchema, {
      items: [{ ...session, has_report: false }],
      next_cursor: "cursor-1",
    });
    expect(r.success).toBe(true);
  });

  it("bulk delete request requires ids", () => {
    expect(v.safeParse(BulkDeleteSessionsRequestSchema, { ids: [session.id] }).success).toBe(true);
    expect(v.safeParse(BulkDeleteSessionsRequestSchema, { ids: [] }).success).toBe(false);
    expect(
      v.safeParse(BulkDeleteSessionsResponseSchema, { deleted: 1, missing: [session.id] }).success,
    ).toBe(true);
  });

  it("export request allows omitted ids", () => {
    expect(v.safeParse(ExportSessionsRequestSchema, {}).success).toBe(true);
    expect(v.safeParse(ExportSessionsRequestSchema, { ids: [session.id] }).success).toBe(true);
  });
});

describe("export bundle", () => {
  const bundle = {
    version: 1,
    exported_at: "2026-12-01T12:00:00.000Z",
    app_version: "0.1.0",
    sessions: [
      {
        session,
        turns: [],
        report: {
          session_id: session.id,
          overall_score: 7,
          coverage_pct: 80,
          competencies: [],
          model_answers: [],
          generated_at: "2026-12-01T11:00:00.000Z",
        },
      },
    ],
  };

  it("validates a full bundle", () => {
    expect(v.safeParse(ExportBundleSchema, bundle).success).toBe(true);
  });

  it("rejects a wrong version", () => {
    expect(v.safeParse(ExportBundleSchema, { ...bundle, version: 2 }).success).toBe(false);
  });
});

describe("health + audio contracts", () => {
  it("health response shape", () => {
    const r = v.safeParse(HealthResponseSchema, {
      ok: true,
      version: "0.1.0",
      uptime_s: 12.5,
      checks: { db: "ok", llm: "ok", voice_models: "missing" },
      errors: [],
      metrics: { "http.requests": 3 },
    });
    expect(r.success).toBe(true);
  });

  it("speech request requires input", () => {
    expect(
      v.safeParse(SpeechRequestSchema, { input: "hello", response_format: "wav" }).success,
    ).toBe(true);
    expect(v.safeParse(SpeechRequestSchema, { input: "" }).success).toBe(false);
    expect(v.safeParse(SpeechRequestSchema, { input: "hi", response_format: "mp3" }).success).toBe(
      false,
    );
  });

  it("transcription response shape", () => {
    expect(v.safeParse(TranscriptionResponseSchema, { text: "hi" }).success).toBe(true);
  });
});
