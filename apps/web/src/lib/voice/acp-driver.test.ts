import { afterEach, describe, expect, it, vi } from "vitest";
import { AcpVoiceDriver } from "./acp-driver";

/** Deterministic WebSocket stub: records sends, surfaces server messages. */
class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = 1;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
    // the driver assigns onopen right after construction
    setTimeout(() => this.onopen?.(), 0);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
  }
  /** test helper: server pushes a message */
  serverSend(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

const speakerCalls: string[] = [];
const speaker = {
  async speak(text: string): Promise<void> {
    speakerCalls.push(text);
  },
  cancel(): void {
    /* noop */
  },
};

async function connected(): Promise<AcpVoiceDriver> {
  const driver = new AcpVoiceDriver("s-1", {
    WebSocketCtor: FakeWebSocket as unknown as new (url: string) => WebSocket,
    speaker,
    capture: async () => {
      throw new Error("no mic in test"); // text-first degradation path
    },
  });
  await driver.start();
  return driver;
}

afterEach(() => {
  FakeWebSocket.instances.length = 0;
  speakerCalls.length = 0;
  vi.restoreAllMocks();
});

describe("AcpVoiceDriver", () => {
  it("connects, reports ready, and sends user turns as text", async () => {
    const driver = await connected();
    const ws = FakeWebSocket.instances[0]!;
    expect(driver.status).toBe("connected"); // degraded to text-only, still connected
    expect(ws.url).toContain("/v1/sessions/s-1/acp");

    ws.serverSend({ t: "status", state: "ready", agent: "fake 0.1" });
    driver.sendText("hello there");
    expect(ws.sent).toContain(JSON.stringify({ t: "user_turn", text: "hello there" }));
    await driver.stop();
  });

  it("streams agent chunks into sentence-sized speaker calls", async () => {
    const driver = await connected();
    const ws = FakeWebSocket.instances[0]!;
    ws.serverSend({ t: "agent_chunk", text: "Hello there, this is the agent speaking now. " });
    ws.serverSend({ t: "agent_chunk", text: "How are you doing today?" });
    await driver.flush();
    expect(speakerCalls).toEqual([
      "Hello there, this is the agent speaking now.",
      "How are you doing today?",
    ]);
    await driver.stop();
  });

  it("emits onUserTurn and onAgentTurn from transcript messages", async () => {
    const driver = await connected();
    const ws = FakeWebSocket.instances[0]!;
    const seen: string[] = [];
    driver.events.onUserTurn = (turn) => seen.push(`user:${turn.text}`);
    driver.events.onAgentTurn = (turn) => seen.push(`agent:${turn.text}`);
    ws.serverSend({
      t: "user_transcript",
      turn: {
        id: crypto.randomUUID(),
        session_id: crypto.randomUUID(),
        seq: 0,
        speaker: "user",
        text: "hi",
        created_at: new Date().toISOString(),
        source: "voice",
      },
    });
    ws.serverSend({
      t: "agent_transcript",
      turn: {
        id: crypto.randomUUID(),
        session_id: crypto.randomUUID(),
        seq: 1,
        speaker: "agent",
        text: "echo: hi",
        created_at: new Date().toISOString(),
        source: "voice",
      },
      stop_reason: "end_turn",
    });
    expect(seen).toEqual(["user:hi", "agent:echo: hi"]);
    await driver.stop();
  });

  it("interrupt cancels speech and notifies the bridge", async () => {
    const driver = await connected();
    const ws = FakeWebSocket.instances[0]!;
    ws.serverSend({ t: "agent_chunk", text: "long running sentence that keeps going." });
    driver.interrupt();
    expect(ws.sent).toContain(JSON.stringify({ t: "cancel" }));
    expect(driver.agentSpeaking).toBe(false);
    await driver.stop();
  });

  it("mic failure degrades to text-only instead of erroring", async () => {
    const onError = vi.fn();
    const driver = await connected();
    driver.onError = onError;
    // connected already exercised the failed capture path
    expect(driver.status).toBe("connected");
    await driver.stop();
  });
});
