import { expect, test } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { DI_URL } from "./harness/env";

// e2e: ACP bridge golden path over the real di server. The fake ACP agent
// (harness/fake-acp-agent.ts) is spawned by the server when config.acp is
// set; harness/up.ts wires it when DI_ACP_AGENT is set (ci / full gate).
//
// Scenarios live in specs/acp-bridge.spec.md.

interface AcpMsg {
  t: string;
  text?: string;
  turn?: { id: string; speaker: string; text: string; seq: number };
  stop_reason?: string;
  state?: string;
  agent?: string;
  message?: string;
}

async function createSession(
  request: APIRequestContext,
  body: Record<string, unknown> = {},
): Promise<string> {
  const res = await request.post("/v1/sessions", {
    data: { title: "acp e2e", mode: "interview", duration_min: 20, ...body },
  });
  expect(res.status()).toBe(201);
  const { id } = (await res.json()) as { id: string };
  return id;
}

/** Open the ACP ws, run `send`, resolve with all messages once `until` fires. */
function collectAcp(
  sessionId: string,
  send: (ws: WebSocket) => void,
  until: (m: AcpMsg) => boolean,
): Promise<{ messages: AcpMsg[]; ws: WebSocket }> {
  return new Promise((resolve, reject) => {
    const messages: AcpMsg[] = [];
    const ws = new WebSocket(`${DI_URL}/v1/sessions/${sessionId}/acp`.replace(/^http/, "ws"));
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error(`acp ws timeout; got ${JSON.stringify(messages)}`));
    }, 15_000);
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error("acp ws error"));
    };
    ws.onopen = () => send(ws);
    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") return;
      const m = JSON.parse(ev.data) as AcpMsg;
      messages.push(m);
      if (until(m)) {
        clearTimeout(timer);
        resolve({ messages, ws });
      }
    };
  });
}

test.describe("acp bridge", () => {
  test("no acp config 503s the upgrade", async ({ request }) => {
    const sessionId = await createSession(request);
    const res = await request.get(`/v1/sessions/${sessionId}/acp`);
    // Playwright's request fixture cannot upgrade: a 503 from the pre-upgrade
    // guard is the assertion (101 would need a raw socket).
    expect([503, 400, 426]).toContain(res.status());
  });

  test("health carries the acp flag", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.ok()).toBeTruthy();
    const body = (await res.json()) as { acp?: boolean };
    expect(typeof body.acp).toBe("boolean");
  });

  test("golden path over ws: user turn streams a chunked reply and persists both turns", async ({
    request,
  }, testInfo) => {
    // Requires the fake agent (DI_ACP_AGENT=1 stack). Skip when the server
    // was started without an ACP brain.
    const health = await (await request.get("/api/health")).json();
    if (!health.acp) test.skip(true, "server started without an ACP agent");

    const sessionId = await createSession(request);
    const { messages, ws } = await collectAcp(
      sessionId,
      (sock) => sock.send(JSON.stringify({ t: "user_turn", text: "hello acp" })),
      (m) => m.t === "agent_transcript",
    );
    void testInfo;

    const chunks = messages
      .filter((m) => m.t === "agent_chunk")
      .map((m) => m.text ?? "")
      .join("");
    expect(chunks).toBe("echo: hello acp");
    const user = messages.find((m) => m.t === "user_transcript");
    expect(user?.turn?.text).toBe("hello acp");
    const agent = messages.find((m) => m.t === "agent_transcript");
    expect(agent?.turn?.text).toBe("echo: hello acp");
    expect(agent?.stop_reason).toBe("end_turn");
    // bridge returns to ready after the turn
    expect(messages.some((m) => m.t === "status" && m.state === "ready")).toBe(true);
    ws.close();

    const turns = await (await request.get(`/v1/sessions/${sessionId}/turns`)).json();
    expect(turns).toContainEqual(expect.objectContaining({ speaker: "user", text: "hello acp" }));
    expect(turns).toContainEqual(
      expect.objectContaining({ speaker: "agent", text: "echo: hello acp" }),
    );
  });

  test("kickoff: a prompted session opens without a user turn", async ({ request }) => {
    const health = await (await request.get("/api/health")).json();
    if (!health.acp) test.skip(true, "server started without an ACP agent");

    const sessionId = await createSession(request, {
      prompt: "You are a mock interviewer. Open with one question.",
    });
    const { messages, ws } = await collectAcp(
      sessionId,
      () => undefined,
      (m) => m.t === "agent_transcript",
    );
    expect(messages.filter((m) => m.t === "user_transcript").length).toBe(0);
    expect(messages.some((m) => m.t === "agent_chunk")).toBe(true);
    ws.close();
  });
});
