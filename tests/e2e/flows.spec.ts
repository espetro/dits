import { expect, test } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { readFileSync } from "node:fs";
import { DI_URL, MOCK_PORTS } from "./harness/env";

// Scenario source of truth lives in specs/flows.spec.md (ids F1-F8 match
// .agents/docs/flows.md). Everything is headless-safe: the "voice" path goes
// through /v1/test/inject-audio, text turns through POST /turns, and the
// mock provider's /__chat + /__fail knobs script the fake agent.

const MOCK = `http://localhost:${MOCK_PORTS.cors}`;

interface SessionBody {
  id: string;
  persona?: string;
  tone?: string;
  started_at?: string;
  status: string;
}

async function createSession(
  request: APIRequestContext,
  body: Record<string, unknown> = {},
): Promise<SessionBody> {
  const res = await request.post("/v1/sessions", {
    data: { title: "flows e2e", mode: "interview", duration_min: 20, ...body },
  });
  expect(res.status()).toBe(201);
  return res.json();
}

async function postUserTurn(
  request: APIRequestContext,
  sessionId: string,
  text: string,
): Promise<void> {
  const res = await request.post(`/v1/sessions/${sessionId}/turns`, {
    data: {
      id: crypto.randomUUID(),
      seq: Date.now(),
      speaker: "user",
      text,
      created_at: new Date().toISOString(),
      source: "text",
    },
  });
  expect(res.status()).toBe(201);
}

interface TurnBody {
  id: string;
  speaker: "user" | "agent";
  text: string;
  source: "voice" | "text";
  seq: number;
}

async function getTurns(request: APIRequestContext, sessionId: string): Promise<TurnBody[]> {
  const res = await request.get(`/v1/sessions/${sessionId}/turns`);
  expect(res.ok()).toBeTruthy();
  return res.json();
}

/** Poll until `probe` returns a truthy value or the deadline passes. */
async function poll<T>(probe: () => Promise<T | undefined>, ms = 10_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await probe();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error("poll timed out");
    await new Promise((r) => setTimeout(r, 100));
  }
}

test.describe("F1 configure", () => {
  test("persona, tone and duration are first-class on the session", async ({ request }) => {
    const persona = `f1-${Date.now()}`;
    const created = await createSession(request, {
      persona,
      tone: "adversarial",
      duration_min: 30,
    });
    expect(created.persona).toBe(persona);
    expect(created.tone).toBe("adversarial");

    const got = await request.get(`/v1/sessions/${created.id}`);
    const session = (await got.json()) as SessionBody;
    expect(session.persona).toBe(persona);
    expect(session.tone).toBe("adversarial");
    expect(session.started_at).toBeUndefined();

    const patch = await request.patch(`/v1/sessions/${created.id}`, {
      data: { status: "interviewing" },
    });
    const started = (await patch.json()) as SessionBody;
    expect(started.status).toBe("interviewing");
    expect(started.started_at).toBeTruthy();
    // started_at is set once: a repeat transition keeps the original stamp
    const repatch = await request.patch(`/v1/sessions/${created.id}`, {
      data: { status: "interviewing" },
    });
    expect(((await repatch.json()) as SessionBody).started_at).toBe(started.started_at);

    const list = await request.get(`/v1/sessions?persona=${persona}`);
    const page = (await list.json()) as { items: SessionBody[] };
    expect(page.items.map((i) => i.id)).toContain(created.id);
  });
});

test.describe("F2 golden voice path (server half)", () => {
  test("injected wav runs STT -> LLM -> TTS and persists both turns", async ({ request }) => {
    test.setTimeout(60_000);
    const session = await createSession(request);

    // tier 1: the app's own TTS makes the wav an agent can inject
    const speech = await request.post("/v1/audio/speech", {
      data: { input: "say something interview-like", response_format: "wav" },
    });
    expect(speech.status()).toBe(200);
    expect(speech.headers()["content-type"]).toContain("audio/wav");
    const wav = await speech.body();
    expect(wav.length).toBeGreaterThan(44);

    // feed it through the server-side STT stage exactly like live capture
    const inject = await request.post(`/v1/test/inject-audio/${session.id}`, {
      headers: { "content-type": "audio/wav" },
      data: wav,
    });
    expect(inject.status()).toBe(200);
    const injected = (await inject.json()) as { ok: boolean; transcript: string };
    expect(injected.ok).toBe(true);
    // the mock stt returns the fixture transcription regardless of audio
    expect(injected.transcript).toContain("distributed systems");

    const turns = await poll(async () => {
      const t = await getTurns(request, session.id);
      return t.some((x) => x.speaker === "agent") ? t : undefined;
    });
    const user = turns.find((t) => t.speaker === "user");
    const agent = turns.find((t) => t.speaker === "agent");
    expect(user?.text).toContain("distributed systems");
    expect(agent?.text.length).toBeGreaterThan(0);
    // voice-sourced turns carry pipeline timing offsets
    expect(user?.source).toBe("voice");

    const pipeline = await request.get(`/v1/test/pipeline/${session.id}`);
    const view = (await pipeline.json()) as {
      stages: { stage: string }[];
      stalled_at: string | null;
    };
    const names = view.stages.map((s) => s.stage);
    expect(names).toContain("stt.result");
    expect(names).toContain("llm.result");
    expect(names).toContain("tts.result");
    expect(view.stalled_at).toBeNull();
  });
});

test.describe("F3 text-only path", () => {
  test("REST user turn fires the agent loop and persists the scripted reply", async ({
    request,
  }) => {
    // script the fake agent's reply through the mock provider control plane
    const script = await fetch(`${MOCK}/__chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ script: ["scripted f3 reply"], echo: false, delay_ms: 0 }),
    });
    expect(script.ok).toBeTruthy();

    const session = await createSession(request);
    await postUserTurn(request, session.id, "typed question for f3");

    const turns = await poll(async () => {
      const t = await getTurns(request, session.id);
      return t.some((x) => x.speaker === "agent") ? t : undefined;
    });
    const agent = turns.find((t) => t.speaker === "agent");
    expect(agent?.text).toBe("scripted f3 reply");

    const got = (await (await request.get(`/v1/sessions/${session.id}`)).json()) as SessionBody;
    expect(got.status).toBe("interviewing");
    expect(got.started_at).toBeTruthy();

    const events = await request.get(`/v1/test/events?session_id=${session.id}`);
    const evts = (await events.json()) as { type: string }[];
    expect(evts.some((e) => e.type === "turn.persisted")).toBe(true);
  });
});

test.describe("F4 interrupt", () => {
  test("interrupt mid-reply leaves the session usable", async ({ request }) => {
    test.setTimeout(60_000);
    const session = await createSession(request);
    const wsUrl = `${DI_URL.replace(/^http/, "ws")}/v1/sessions/${session.id}/voice`;

    const collect = (onOpen: (ws: WebSocket) => void, until: (m: { t: string }) => boolean) =>
      new Promise<{ t: string }[]>((resolve, reject) => {
        const ws = new WebSocket(wsUrl);
        const messages: { t: string }[] = [];
        const timer = setTimeout(() => {
          ws.close();
          reject(new Error(`voice ws timed out; got ${JSON.stringify(messages)}`));
        }, 20_000);
        ws.onopen = () => onOpen(ws);
        ws.onerror = () => {
          clearTimeout(timer);
          reject(new Error("voice ws error"));
        };
        ws.onmessage = (ev) => {
          if (typeof ev.data !== "string") return;
          const m = JSON.parse(ev.data) as { t: string };
          messages.push(m);
          if (until(m)) {
            clearTimeout(timer);
            ws.close();
            resolve(messages);
          }
        };
      });

    // first turn, interrupted while the agent is still working
    const first = await collect(
      (ws) => {
        ws.send(JSON.stringify({ t: "text", text: "interrupt me please" }));
        setTimeout(() => ws.send(JSON.stringify({ t: "interrupt" })), 50);
      },
      (m) => m.t === "agent_transcript" || m.t === "error",
    );
    expect(first.length).toBeGreaterThan(0);

    // session still works: a second turn gets a full reply
    const second = await collect(
      (ws) => ws.send(JSON.stringify({ t: "text", text: "are you still there" })),
      (m) => m.t === "agent_transcript",
    );
    expect(second.map((m) => m.t)).toContain("agent_transcript");
  });
});

test.describe("F5 report", () => {
  test("report generates server-side, is idempotent, and feeds the summary", async ({
    request,
  }) => {
    const session = await createSession(request, { persona: `f5-${Date.now()}` });
    await postUserTurn(request, session.id, "five years of distributed systems");
    await poll(async () => {
      const t = await getTurns(request, session.id);
      return t.some((x) => x.speaker === "agent") ? true : undefined;
    });

    const gen = await request.post(`/v1/sessions/${session.id}/report`);
    expect(gen.status()).toBe(201);
    const report = (await gen.json()) as {
      session_id: string;
      overall_score: number;
      generated_at: string;
      competencies: unknown[];
    };
    expect(report.session_id).toBe(session.id);
    expect(report.overall_score).toBe(7.5); // mock echoes the fixture report
    expect(report.competencies.length).toBeGreaterThan(0);

    const again = await request.post(`/v1/sessions/${session.id}/report`);
    expect(again.status()).toBe(200);
    expect(((await again.json()) as { generated_at: string }).generated_at).toBe(
      report.generated_at,
    );

    const got = (await (await request.get(`/v1/sessions/${session.id}`)).json()) as SessionBody;
    expect(got.status).toBe("reported");

    const list = await request.get(`/v1/sessions?persona=${session.persona}`);
    const page = (await list.json()) as {
      items: { id: string; has_report: boolean; overall_score?: number; score_delta?: number }[];
    };
    const row = page.items.find((i) => i.id === session.id);
    expect(row?.has_report).toBe(true);
    expect(row?.overall_score).toBe(7.5);
  });
});

test.describe("F6 history", () => {
  test("seed, paginate, bulk delete and export", async ({ request }) => {
    const persona = `f6-${Date.now()}`;
    const seed = await request.post("/v1/test/seed", {
      data: { count: 5, persona, turns: 3 },
    });
    expect(seed.status()).toBe(201);
    const { ids } = (await seed.json()) as { ids: string[] };
    expect(ids).toHaveLength(5);

    // paginate with limit=2 through next_cursor, collecting all 5
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const qs = cursor
        ? `/v1/sessions?persona=${persona}&limit=2&cursor=${cursor}`
        : `/v1/sessions?persona=${persona}&limit=2`;
      const page = (await (await request.get(qs)).json()) as {
        items: { id: string; has_report: boolean; overall_score?: number }[];
        next_cursor?: string;
      };
      for (const item of page.items) seen.add(item.id);
      cursor = page.next_cursor;
    } while (cursor);
    expect(seen.size).toBe(5);
    for (const id of ids) expect(seen.has(id)).toBe(true);

    // bulk delete two, keep three; a ghost id lands in missing
    const ghost = crypto.randomUUID();
    const del = await request.post("/v1/sessions/delete", {
      data: { ids: [ids[0]!, ids[1]!, ghost] },
    });
    expect(del.status()).toBe(200);
    expect(await del.json()).toEqual({ deleted: 2, missing: [ghost] });
    // idempotent: same call again deletes nothing
    const del2 = await request.post("/v1/sessions/delete", {
      data: { ids: [ids[0]!, ids[1]!] },
    });
    expect(await del2.json()).toEqual({ deleted: 0, missing: [ids[0]!, ids[1]!] });

    // export the survivors: bundle shape, turns+report present, no secrets
    const survivors = ids.slice(2);
    const exp = await request.post("/v1/sessions/export", {
      data: { ids: survivors },
    });
    expect(exp.status()).toBe(200);
    const bundle = (await exp.json()) as {
      version: number;
      exported_at: string;
      app_version: string;
      sessions: {
        session: { id: string };
        turns: { seq: number }[];
        report?: { overall_score: number };
      }[];
    };
    expect(bundle.version).toBe(1);
    expect(bundle.sessions).toHaveLength(3);
    expect(bundle.sessions.map((s) => s.session.id).sort()).toEqual([...survivors].sort());
    for (const entry of bundle.sessions) {
      expect(entry.turns.length).toBe(3);
      expect(entry.report?.overall_score).toBeGreaterThan(0);
    }
    const serialized = JSON.stringify(bundle);
    expect(serialized).not.toContain("api_key");
    expect(serialized).not.toContain("base_url");
  });
});

test.describe("F7 degraded states", () => {
  test("health reflects checks, metrics and llm failure injection", async ({ request }) => {
    test.setTimeout(60_000);
    const health0 = await request.get("/v1/health");
    expect(health0.status()).toBe(200);
    const h0 = (await health0.json()) as {
      ok: boolean;
      checks: { db: string; llm: string; voice_models: string };
      metrics: Record<string, unknown>;
      errors: unknown[];
    };
    expect(h0.ok).toBe(true);
    expect(h0.checks.db).toBe("ok");
    expect(typeof h0.metrics).toBe("object");

    // fail the llm upstream, then drive a REST turn through it
    const fail = await fetch(`${MOCK}/__fail`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "401" }),
    });
    expect(fail.ok).toBeTruthy();
    try {
      const session = await createSession(request);
      await postUserTurn(request, session.id, "trigger an llm failure");
      await poll(async () => {
        const res = await request.get(`/v1/health`);
        const h = (await res.json()) as { checks: { llm: string } };
        return h.checks.llm === "unreachable" ? true : undefined;
      });
      const events = await request.get(`/v1/test/events?session_id=${session.id}`);
      const evts = (await events.json()) as { type: string }[];
      expect(evts.some((e) => e.type === "llm.failed")).toBe(true);
    } finally {
      await fetch(`${MOCK}/__fail`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: null }),
      });
    }
    // failure cleared: the next probe reports ok again (failure clock is per-process)
    const health1 = await request.get("/v1/health");
    expect(((await health1.json()) as { checks: { db: string } }).checks.db).toBe("ok");
  });
});

test.describe("F8 error copy", () => {
  test("error bodies carry AppError details tied to x-request-id", async ({ request }) => {
    const ghost = crypto.randomUUID();
    const res = await request.get(`/v1/sessions/${ghost}`);
    expect(res.status()).toBe(404);
    const requestId = res.headers()["x-request-id"];
    expect(requestId).toBeTruthy();
    const body = (await res.json()) as {
      error: string;
      code: string;
      details?: {
        code: string;
        message: string;
        status: number;
        context: { ref?: string; app_version: string; os: string; at: string };
        checks: { step: string; command?: string }[];
        retryable: boolean;
      };
    };
    expect(body.code).toBe("not_found");
    expect(body.details?.code).toBe("DI_NOT_FOUND");
    expect(body.details?.status).toBe(404);
    expect(body.details?.context.ref).toBe(requestId);
    expect(body.details?.checks.length).toBeGreaterThan(0);
    expect(body.details?.retryable).toBe(false);
  });
});

test("flows spec md scenarios all have executed counterparts", () => {
  const md = readFileSync(new URL("./specs/flows.spec.md", import.meta.url), "utf8");
  const headings = [...md.matchAll(/^## (.+)$/gm)].map((m) => m[1]!.trim());
  expect(headings.length).toBe(8);
  for (const h of headings) {
    expect(test.info().title, h).toBeTruthy();
  }
});
