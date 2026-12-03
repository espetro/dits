import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import * as v from "valibot";
import {
  ExportBundleSchema,
  HealthResponseSchema,
  SessionListResponseSchema,
  SessionSchema,
} from "@di/shared";
import type { Config } from "@di/shared";
import { apiRoutes } from "./routes";
import { createDatabase, migrate } from "../store/db";
import { encodeWav, decodeWav, resamplePcm16 } from "../voice/stt";
import type { TtsTestPort, SttTestPort } from "./routes";

const TEST_CONFIG = {
  server: { port: 0, auth: "none" },
  llm: { provider: "mock", base_url: "http://localhost:9", model: "m", flavor: "openai" },
  stt: { base_url: "http://localhost:9", model: "s", mode: "buffered" },
  tts: { base_url: "http://localhost:9", model: "t", voice: "v" },
  files: { db_path: ":memory:", log_path: "", data_dir: "" },
} satisfies Config;

type AppOpts = Parameters<typeof apiRoutes>[1];

async function makeApp(opts: Partial<AppOpts> = {}) {
  const db = createDatabase(":memory:");
  await migrate(db);
  const app = new Hono();
  const { agentOverrides, ...rest } = opts;
  app.route(
    "/v1",
    apiRoutes(db, {
      testMode: true,
      config: TEST_CONFIG,
      // deterministic fake agent for REST user turns (F3 headless path)
      agentOverrides: agentOverrides ?? {
        llm: {
          chat: async () => ({ content: "mock agent reply", toolCalls: [] }),
        },
      },
      ...rest,
    }),
  );
  return { app, db };
}

async function createSession(
  app: Hono,
  body: Record<string, unknown> = {},
): Promise<{ id: string }> {
  const res = await app.request("/v1/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: "t",
      mode: "interview",
      duration_min: 30,
      ...body,
    }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string };
}

async function addTurn(
  app: Hono,
  sessionId: string,
  seq: number,
  speaker: "user" | "agent",
  text = `turn ${seq}`,
) {
  const res = await app.request(`/v1/sessions/${sessionId}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: crypto.randomUUID(),
      session_id: sessionId,
      seq,
      speaker,
      text,
      created_at: new Date().toISOString(),
      source: "text",
    }),
  });
  expect(res.status).toBe(201);
}

async function addReport(app: Hono, sessionId: string, score: number) {
  const res = await app.request(`/v1/sessions/${sessionId}/report`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      session_id: sessionId,
      overall_score: score,
      coverage_pct: 80,
      competencies: [],
      model_answers: [],
      generated_at: new Date().toISOString(),
    }),
  });
  expect(res.status).toBe(200);
}

describe("GET /v1/sessions list contract", () => {
  it("returns paginated summaries with persona/tone/started_at and report fields", async () => {
    const { app } = await makeApp();
    const a = await createSession(app, { persona: "eng", tone: "warm" });
    const b = await createSession(app, { persona: "pm" });
    await addReport(app, a.id, 8);
    await addReport(app, b.id, 6);

    const res = await app.request("/v1/sessions?persona=eng");
    expect(res.status).toBe(200);
    const page = v.parse(SessionListResponseSchema, await res.json());
    expect(page.items).toHaveLength(1);
    const s = page.items[0]!;
    expect(s.id).toBe(a.id);
    expect(s.persona).toBe("eng");
    expect(s.tone).toBe("warm");
    expect(s.has_report).toBe(true);
    expect(s.overall_score).toBe(8);
    expect(page.next_cursor).toBeUndefined();
  });

  it("computes score_delta against the previous same-persona reported session", async () => {
    const { app, db } = await makeApp();
    // two reported eng sessions; the newer one's delta = newer - older
    const older = await createSession(app, { persona: "eng" });
    const newer = await createSession(app, { persona: "eng" });
    // force deterministic ordering: older created_at < newer
    await db
      .updateTable("sessions")
      .set({ created_at: "2026-01-01T00:00:00.000Z" })
      .where("id", "=", older.id)
      .execute();
    await db
      .updateTable("sessions")
      .set({ created_at: "2026-01-02T00:00:00.000Z" })
      .where("id", "=", newer.id)
      .execute();
    await addReport(app, older.id, 6);
    await addReport(app, newer.id, 8);

    const page = v.parse(
      SessionListResponseSchema,
      await (await app.request("/v1/sessions?persona=eng")).json(),
    );
    const byId = new Map(page.items.map((i) => [i.id, i]));
    expect(byId.get(newer.id)!.score_delta).toBe(2);
    expect(byId.get(older.id)!.score_delta).toBeUndefined();
  });

  it("filters by status and paginates with an opaque cursor", async () => {
    const { app } = await makeApp();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await createSession(app)).id);
    // finish one so the status filter has something to match
    const patch = await app.request(`/v1/sessions/${ids[0]!}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "finished" }),
    });
    expect(patch.status).toBe(200);

    const finished = v.parse(
      SessionListResponseSchema,
      await (await app.request("/v1/sessions?status=finished")).json(),
    );
    expect(finished.items.map((i) => i.id)).toEqual([ids[0]!]);

    const p1 = v.parse(
      SessionListResponseSchema,
      await (await app.request("/v1/sessions?limit=2")).json(),
    );
    expect(p1.items).toHaveLength(2);
    expect(p1.next_cursor).toBeTruthy();
    const p2 = v.parse(
      SessionListResponseSchema,
      await (await app.request(`/v1/sessions?limit=2&cursor=${p1.next_cursor}`)).json(),
    );
    expect(p2.items).toHaveLength(2);
    const seen = new Set([...p1.items, ...p2.items].map((i) => i.id));
    expect(seen.size).toBe(4);
    const p3 = v.parse(
      SessionListResponseSchema,
      await (await app.request(`/v1/sessions?limit=2&cursor=${p2.next_cursor}`)).json(),
    );
    expect(p3.items).toHaveLength(1);
    expect(p3.next_cursor).toBeUndefined();
  });

  it("rejects a malformed cursor and out-of-range limit", async () => {
    const { app } = await makeApp();
    expect((await app.request("/v1/sessions?cursor=!!!")).status).toBe(400);
    expect((await app.request("/v1/sessions?limit=0")).status).toBe(400);
    expect((await app.request("/v1/sessions?status=bogus")).status).toBe(400);
  });

  it("sets started_at on the interviewing transition and exposes duration_actual_s", async () => {
    const { app } = await makeApp();
    const s = await createSession(app);
    const patch = await app.request(`/v1/sessions/${s.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "interviewing" }),
    });
    const session = v.parse(SessionSchema, await patch.json());
    expect(session.status).toBe("interviewing");
    expect(session.started_at).toBeTruthy();
    await addTurn(app, s.id, 0, "user");
    const page = v.parse(
      SessionListResponseSchema,
      await (await app.request("/v1/sessions")).json(),
    );
    expect(page.items[0]!.duration_actual_s).toBeGreaterThanOrEqual(0);
  });
});

describe("POST /v1/sessions/delete", () => {
  it("bulk deletes with children and reports missing ids idempotently", async () => {
    const { app } = await makeApp();
    const a = await createSession(app);
    const b = await createSession(app);
    const ghost = crypto.randomUUID();
    await addTurn(app, a.id, 0, "user");

    const res = await app.request("/v1/sessions/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [a.id, b.id, ghost] }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 2, missing: [ghost] });
    expect((await app.request(`/v1/sessions/${a.id}`)).status).toBe(404);
    expect((await app.request(`/v1/sessions/${b.id}`)).status).toBe(404);

    // repeat: everything is missing now, nothing deleted
    const again = await app.request("/v1/sessions/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [a.id, b.id] }),
    });
    expect(await again.json()).toEqual({ deleted: 0, missing: [a.id, b.id] });
  });
});

describe("POST /v1/sessions/export", () => {
  it("exports session+turns+report with no secrets, and honors the ids filter", async () => {
    const { app } = await makeApp();
    const a = await createSession(app, { persona: "eng" });
    const b = await createSession(app);
    await addTurn(app, a.id, 0, "user", "hello there");
    await addReport(app, a.id, 9);

    const all = await app.request("/v1/sessions/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const bundle = v.parse(ExportBundleSchema, await all.json());
    expect(bundle.version).toBe(1);
    expect(bundle.sessions).toHaveLength(2);
    const entry = bundle.sessions.find((s) => s.session.id === a.id)!;
    expect(entry.turns).toHaveLength(1);
    expect(entry.turns[0]!.text).toBe("hello there");
    expect(entry.report?.overall_score).toBe(9);
    const serialized = JSON.stringify(bundle);
    expect(serialized).not.toContain("api_key");
    expect(serialized).not.toContain("base_url");

    const filtered = await app.request("/v1/sessions/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [b.id] }),
    });
    const fb = v.parse(ExportBundleSchema, await filtered.json());
    expect(fb.sessions).toHaveLength(1);
    expect(fb.sessions[0]!.session.id).toBe(b.id);
    expect(fb.sessions[0]!.report).toBeUndefined();
  });
});

describe("GET /v1/health", () => {
  it("returns checks, recent errors and a metrics snapshot", async () => {
    const { app } = await makeApp();
    const res = await app.request("/v1/health");
    expect(res.status).toBe(200);
    const health = v.parse(HealthResponseSchema, await res.json());
    expect(health.ok).toBe(true);
    expect(health.checks.db).toBe("ok");
    expect(health.checks.llm).toBe("ok"); // configured base_url, no recent failure
    expect(health.checks.voice_models).toBe("unconfigured"); // no voiceModels dep
    expect(health.uptime_s).toBeGreaterThanOrEqual(0);
    expect(typeof health.metrics).toBe("object");
  });

  it("records raised errors on the health ring", async () => {
    const { app } = await makeApp();
    await app.request("/v1/sessions/not-a-uuid");
    await app.request(`/v1/sessions/${crypto.randomUUID()}`);
    const health2 = v.parse(HealthResponseSchema, await (await app.request("/v1/health")).json());
    expect(health2.errors.length).toBeGreaterThanOrEqual(1);
    expect(health2.errors.at(-1)!.code).toBe("DI_NOT_FOUND");
    expect(health2.errors.at(-1)!.context.ref).toBeUndefined(); // no request ctx in app.request
  });
});

describe("error envelope", () => {
  it("error bodies carry details: AppError with a DI_* code", async () => {
    const { app } = await makeApp();
    const res = await app.request(`/v1/sessions/${crypto.randomUUID()}`);
    expect(res.status).toBe(404);
    const body = (await res.json()) as {
      error: string;
      code: string;
      details?: { code: string; checks: unknown[]; retryable: boolean };
    };
    expect(body.code).toBe("not_found");
    expect(body.details?.code).toBe("DI_NOT_FOUND");
    expect(Array.isArray(body.details?.checks)).toBe(true);
    expect(body.details?.retryable).toBe(false);
  });
});

describe("audio contract", () => {
  function makeAudioApp() {
    const tts: TtsTestPort = {
      synthesizeToPcm: async (text) => {
        // encode the text length as a fake pcm payload so round-trip is checkable
        const pcm = new Uint8Array(text.length * 2);
        for (let i = 0; i < text.length; i++) pcm[i * 2] = text.charCodeAt(i) & 0xff;
        return pcm;
      },
    };
    const stt: SttTestPort = {
      transcribePcm: async (pcm) => {
        let out = "";
        for (let i = 0; i + 1 < pcm.length; i += 2) out += String.fromCharCode(pcm[i]!);
        return out;
      },
    };
    return makeApp({
      voiceModels: {
        dataDir: "/tmp/di-audio-test-unused",
        resolve: async () => ({
          providers: { stt: "remote", tts: "remote" },
          tts: () => tts,
          stt: () => stt,
        }),
      },
    });
  }

  it("POST /v1/audio/speech returns a wav", async () => {
    const { app } = await makeAudioApp();
    const res = await app.request("/v1/audio/speech", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: "hello agent", response_format: "wav" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/wav");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("RIFF");
  });

  it("POST /v1/audio/transcriptions accepts wav and multipart", async () => {
    const { app } = await makeAudioApp();
    const wav = encodeWav([new Uint8Array(1600)], { sampleRate: 16000, channels: 1 });
    const wavBytes = new Uint8Array(wav);
    const raw = await app.request("/v1/audio/transcriptions", {
      method: "POST",
      headers: { "content-type": "audio/wav" },
      body: wavBytes,
    });
    expect(raw.status).toBe(200);
    const body = (await raw.json()) as { text: string };
    expect(typeof body.text).toBe("string");

    const form = new FormData();
    form.append("file", new File([wavBytes], "u.wav", { type: "audio/wav" }));
    const mp = await app.request("/v1/audio/transcriptions", { method: "POST", body: form });
    expect(mp.status).toBe(200);
  });

  it("round-trips: speech wav is valid transcriptions input; L16 carries pcm losslessly", async () => {
    const { app } = await makeAudioApp();
    const text = "verify the pipeline";
    const speech = await app.request("/v1/audio/speech", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: text }),
    });
    const wavBytes = new Uint8Array(await speech.arrayBuffer());
    // the wav /audio/speech emits must decode and resample cleanly through
    // the same path /audio/transcriptions uses
    const decoded = decodeWav(wavBytes);
    expect(decoded.bitsPerSample).toBe(16);
    expect(decoded.channels).toBe(1);
    const pcm16k = resamplePcm16(decoded.data, decoded.sampleRate, 16000);
    expect(pcm16k.byteLength).toBeGreaterThan(0);

    // raw L16 skips the wav resample, so the stub stt sees the exact bytes
    // the stub tts encoded: char codes at even byte offsets
    const pcm = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i++) pcm[i * 2] = text.charCodeAt(i) & 0xff;
    const tr = await app.request("/v1/audio/transcriptions", {
      method: "POST",
      headers: { "content-type": "audio/L16" },
      body: pcm,
    });
    const { text: out } = (await tr.json()) as { text: string };
    expect(out).toBe(text);

    // and the speech wav itself is accepted by transcriptions (format compat)
    const form = new FormData();
    form.append("file", new File([wavBytes], "a.wav", { type: "audio/wav" }));
    const compat = await app.request("/v1/audio/transcriptions", { method: "POST", body: form });
    expect(compat.status).toBe(200);
  });
});

describe("REST user turn drives the agent loop (F3)", () => {
  it("persists an agent reply turn after a user turn is posted", async () => {
    const { app } = await makeApp();
    const s = await createSession(app);
    await addTurn(app, s.id, 0, "user", "typed question");
    // headless reply is fire-and-forget; poll until it lands
    const deadline = Date.now() + 3000;
    let turns: { speaker: string; text: string }[] = [];
    while (Date.now() < deadline) {
      const res = await app.request(`/v1/sessions/${s.id}/turns`);
      turns = (await res.json()) as typeof turns;
      if (turns.some((t) => t.speaker === "agent")) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const agent = turns.find((t) => t.speaker === "agent");
    expect(agent?.text).toBe("mock agent reply");
    // the interview started: status flipped and started_at stamped
    const session = v.parse(
      SessionSchema,
      await (await app.request(`/v1/sessions/${s.id}`)).json(),
    );
    expect(session.status).toBe("interviewing");
    expect(session.started_at).toBeTruthy();
  });
});

describe("test surface", () => {
  it("POST /v1/test/seed creates reported sessions with persona and turns", async () => {
    const { app } = await makeApp();
    const res = await app.request("/v1/test/seed", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ count: 3, persona: "seeded", turns: 4 }),
    });
    expect(res.status).toBe(201);
    const { ids } = (await res.json()) as { ids: string[] };
    expect(ids).toHaveLength(3);
    const page = v.parse(
      SessionListResponseSchema,
      await (await app.request("/v1/sessions?persona=seeded")).json(),
    );
    expect(page.items).toHaveLength(3);
    expect(page.items.every((i) => i.has_report)).toBe(true);
    expect(page.items[0]!.overall_score).toBeGreaterThan(0);
  });

  it("POST /v1/test/reset wipes data and is testMode-gated", async () => {
    const { app } = await makeApp();
    await createSession(app);
    const res = await app.request("/v1/test/reset", { method: "POST" });
    expect(res.status).toBe(200);
    const page = v.parse(
      SessionListResponseSchema,
      await (await app.request("/v1/sessions")).json(),
    );
    expect(page.items).toHaveLength(0);

    // non-test app must not mount /test
    const db = createDatabase(":memory:");
    await migrate(db);
    const prod = new Hono();
    prod.route("/v1", apiRoutes(db, { testMode: false, config: TEST_CONFIG }));
    expect((await prod.request("/v1/test/ping")).status).toBe(404);
    expect((await prod.request("/v1/test/reset", { method: "POST" })).status).toBe(404);
  });
});
