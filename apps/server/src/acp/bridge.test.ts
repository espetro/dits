import { afterEach, describe, expect, it } from "vitest";
import { createDatabase, migrate } from "../store/db";
import { apiRoutes } from "../api/routes";
import { serveApp } from "../api/app";
import type { Config } from "@di/shared";
import { AcpBridge, disposeAllAcpAgents } from "./bridge";
import type { AcpServerMessage } from "@di/shared/acp";
import { AcpAgentProcess } from "./process";

const FAKE_AGENT = new URL("../../../../tests/e2e/harness/fake-acp-agent.ts", import.meta.url)
  .pathname;

function testConfig(): Config {
  return {
    server: { port: 0, auth: "none" },
    llm: { provider: "mock", base_url: "http://localhost:9", model: "m", flavor: "openai" },
    stt: { base_url: "http://localhost:9", model: "s", mode: "buffered" },
    tts: { base_url: "http://localhost:9", model: "t", voice: "v" },
    acp: { command: process.execPath, args: ["run", FAKE_AGENT] },
    files: { db_path: ":memory:", log_path: "", data_dir: "" },
  };
}

interface TestHarness {
  server: ReturnType<typeof Bun.serve>;
  url: string;
  db: Awaited<ReturnType<typeof createDatabase>>;
  createSession: () => Promise<string>;
}

async function makeServer(config: Config = testConfig()): Promise<TestHarness> {
  const { Hono } = await import("hono");
  const db = createDatabase(":memory:");
  await migrate(db);
  const app = new Hono();
  app.route("/v1", apiRoutes(db, { testMode: true }));
  const server = serveApp(app, 0, { config, db });
  return {
    server,
    url: `ws://localhost:${server.port}`,
    db,
    createSession: async () => {
      const res = await fetch(`http://localhost:${server.port}/v1/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "acp test", mode: "interview", duration_min: 30 }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { id: string };
      return body.id;
    },
  };
}

/** One collector per socket; messages arrive as JSON lines. */
async function connect(
  url: string,
  sessionId: string,
): Promise<{ messages: AcpServerMessage[]; ws: WebSocket; closed: Promise<void> }> {
  const messages: AcpServerMessage[] = [];
  const ws = new WebSocket(`${url}/v1/sessions/${sessionId}/acp`);
  const closed = new Promise<void>((resolve) => {
    ws.onclose = () => resolve();
  });
  ws.onmessage = (ev) => messages.push(JSON.parse(String(ev.data)) as AcpServerMessage);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("ws error"));
  });
  return { messages, ws, closed };
}

/** Wait until a message matching pred arrives (or has already arrived). */
async function waitFor(
  messages: AcpServerMessage[],
  pred: (m: AcpServerMessage) => boolean,
  timeoutMs = 5000,
): Promise<AcpServerMessage> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = messages.find(pred);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`condition not met; got ${JSON.stringify(messages)}`);
}

afterEach(() => {
  disposeAllAcpAgents();
});

describe("acp bridge ws", () => {
  it("golden path: user_turn -> agent_chunk stream -> persisted turns", async () => {
    const h = await makeServer();
    const sessionId = await h.createSession();
    const { messages, ws } = await connect(h.url, sessionId);

    await waitFor(messages, (m) => m.t === "status" && m.state === "ready");
    const ready = messages.find(
      (m): m is Extract<AcpServerMessage, { t: "status" }> =>
        m.t === "status" && m.state === "ready",
    );
    expect(ready?.agent).toContain("fake-acp-agent");

    ws.send(JSON.stringify({ t: "user_turn", text: "hello agent" }));
    await waitFor(messages, (m) => m.t === "agent_transcript");

    const user = messages.find((m) => m.t === "user_transcript");
    expect(user && user.turn.text).toBe("hello agent");
    const chunks = messages
      .filter((m) => m.t === "agent_chunk")
      .map((m) => (m as { text: string }).text);
    expect(chunks.join("")).toBe("echo: hello agent");
    const agent = messages.find((m) => m.t === "agent_transcript") as {
      turn: { text: string; speaker: string };
      stop_reason?: string;
    };
    expect(agent.turn.text).toBe("echo: hello agent");
    expect(agent.turn.speaker).toBe("agent");
    expect(agent.stop_reason).toBe("end_turn");

    // status returns to ready after the turn
    expect(messages.filter((m) => m.t === "status" && m.state === "ready").length).toBeGreaterThan(
      1,
    );

    ws.close();
    await h.server.stop(true);
  });

  it("persists both turns with monotonic seqs and interviewing status", async () => {
    const h = await makeServer();
    const sessionId = await h.createSession();
    const { messages, ws } = await connect(h.url, sessionId);
    await waitFor(messages, (m) => m.t === "status" && m.state === "ready");

    ws.send(JSON.stringify({ t: "user_turn", text: "one" }));
    await waitFor(messages, (m) => m.t === "agent_transcript");
    ws.send(JSON.stringify({ t: "user_turn", text: "two" }));
    await waitFor(messages, (m) => m.t === "agent_transcript" && m.turn.text.endsWith("two"));

    const turns = await h.db
      .selectFrom("turns")
      .selectAll()
      .where("session_id", "=", sessionId)
      .orderBy("seq")
      .execute();
    expect(turns.map((t) => [t.speaker, t.text])).toEqual([
      ["user", "one"],
      ["agent", "echo: one"],
      ["user", "two"],
      ["agent", "echo: two"],
    ]);
    const session = await h.db
      .selectFrom("sessions")
      .selectAll()
      .where("id", "=", sessionId)
      .executeTakeFirstOrThrow();
    expect(session.status).toBe("interviewing");
    expect(session.started_at).not.toBeNull();

    ws.close();
    await h.server.stop(true);
  });

  it("rejects a second turn while one is in flight", async () => {
    const h = await makeServer();
    const sessionId = await h.createSession();
    // Bun serializes websocket message handlers, so the concurrency guard is
    // exercised against the bridge directly.
    const messages: AcpServerMessage[] = [];
    const bridge = new AcpBridge({
      config: testConfig(),
      db: h.db,
      sessionId,
      send: (m) => messages.push(m),
    });
    await bridge.start();

    const first = bridge.handleMessage(JSON.stringify({ t: "user_turn", text: "first" }));
    const second = bridge.handleMessage(JSON.stringify({ t: "user_turn", text: "second" }));
    await Promise.all([first, second]);

    const errors = messages.filter((m) => m.t === "error");
    expect(errors.some((m) => (m as { message: string }).message.includes("in flight"))).toBe(true);
    // only the first turn was forwarded
    const turns = await h.db
      .selectFrom("turns")
      .selectAll()
      .where("session_id", "=", sessionId)
      .execute();
    expect(turns.filter((t) => t.speaker === "user").map((t) => t.text)).toEqual(["first"]);

    bridge.close();
    await h.server.stop(true);
  });

  it("unknown session 404s before upgrade", async () => {
    const h = await makeServer();
    const missing = crypto.randomUUID();
    const res = await fetch(`${`http://localhost:${h.server.port}`}/v1/sessions/${missing}/acp`, {
      headers: { upgrade: "websocket" },
    });
    expect(res.status).toBe(404);
    await h.server.stop(true);
  });

  it("no acp config 503s before upgrade", async () => {
    const config = testConfig();
    delete (config as Partial<Config>).acp;
    const h = await makeServer(config);
    const sessionId = await h.createSession();
    const res = await fetch(`${`http://localhost:${h.server.port}`}/v1/sessions/${sessionId}/acp`);
    expect(res.status).toBe(503);
    await h.server.stop(true);
  });

  it("reconnect re-attaches to the same agent session (multi-turn state survives)", async () => {
    const h = await makeServer();
    const sessionId = await h.createSession();
    {
      const { messages, ws } = await connect(h.url, sessionId);
      await waitFor(messages, (m) => m.t === "status" && m.state === "ready");
      ws.send(JSON.stringify({ t: "user_turn", text: "one" }));
      await waitFor(messages, (m) => m.t === "agent_transcript");
      ws.close();
    }
    {
      const { messages, ws } = await connect(h.url, sessionId);
      await waitFor(messages, (m) => m.t === "status" && m.state === "ready");
      ws.send(JSON.stringify({ t: "user_turn", text: "two" }));
      await waitFor(messages, (m) => m.t === "agent_transcript" && m.turn.text.endsWith("two"));
      ws.close();
    }
    const turns = await h.db
      .selectFrom("turns")
      .selectAll()
      .where("session_id", "=", sessionId)
      .orderBy("seq")
      .execute();
    expect(turns.map((t) => t.text)).toEqual(["one", "echo: one", "two", "echo: two"]);
    await h.server.stop(true);
  });

  it("kickoff: a session with a prompt opens the conversation without a user turn", async () => {
    const h = await makeServer();
    const res = await fetch(`http://localhost:${h.server.port}/v1/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "kickoff",
        mode: "interview",
        duration_min: 30,
        prompt: "You are a mock interviewer. Open with one question.",
      }),
    });
    expect(res.status).toBe(201);
    const { id: sessionId } = (await res.json()) as { id: string };
    const { messages, ws } = await connect(h.url, sessionId);
    await waitFor(messages, (m) => m.t === "agent_transcript");

    const agent = messages.find((m) => m.t === "agent_transcript") as {
      turn: { text: string };
    };
    expect(agent.turn.text).toBe("echo: You are a mock interviewer. Open with one question.");
    // no user turn was persisted for the kickoff
    const users = messages.filter((m) => m.t === "user_transcript");
    expect(users.length).toBe(0);

    ws.close();
    await h.server.stop(true);
  });

  it("reconnect after kickoff does not re-run the scenario prompt", async () => {
    const h = await makeServer();
    const res = await fetch(`http://localhost:${h.server.port}/v1/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "kickoff once",
        mode: "interview",
        duration_min: 30,
        prompt: "open",
      }),
    });
    const { id: sessionId } = (await res.json()) as { id: string };
    {
      const { messages, ws } = await connect(h.url, sessionId);
      await waitFor(messages, (m) => m.t === "agent_transcript");
      ws.close();
    }
    {
      const { messages, ws } = await connect(h.url, sessionId);
      await waitFor(messages, (m) => m.t === "status" && m.state === "ready");
      // give any spurious second kickoff a chance to fire
      await new Promise((r) => setTimeout(r, 200));
      expect(messages.filter((m) => m.t === "agent_transcript").length).toBe(0);
      ws.send(JSON.stringify({ t: "user_turn", text: "hi" }));
      await waitFor(messages, (m) => m.t === "agent_transcript");
      ws.close();
    }
    const turns = await h.db
      .selectFrom("turns")
      .selectAll()
      .where("session_id", "=", sessionId)
      .orderBy("seq")
      .execute();
    expect(turns.map((t) => t.text)).toEqual(["echo: open", "hi", "echo: hi"]);
    await h.server.stop(true);
  });

  it("AcpAgentProcess is not leaked as a construction-site violation (sanity)", () => {
    expect(typeof AcpAgentProcess).toBe("function");
  });
});
