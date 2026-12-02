#!/usr/bin/env bun
/**
 * Fake ACP agent for tests: speaks newline-delimited JSON-RPC 2.0 over stdio,
 * implements initialize / session/new / session/prompt / session/cancel.
 * Replies deterministically so tests can assert on exact text: every prompt
 * gets streamed back as "echo: <text>" in two chunks.
 */
import { createInterface } from "node:readline";

const rl = createInterface({ input: process.stdin });
let sessionId: string | undefined;
let cancelled = false;

function send(msg: unknown): void {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg: { id?: number; method?: string; params?: Record<string, unknown> };
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = msg;
  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "fake-acp-agent", version: "0.0.1" },
        agentCapabilities: {},
      },
    });
    return;
  }
  if (method === "session/new") {
    sessionId = crypto.randomUUID();
    send({ jsonrpc: "2.0", id, result: { sessionId } });
    return;
  }
  if (method === "session/prompt") {
    cancelled = false;
    const text = (params?.prompt as { text: string }[] | undefined)?.[0]?.text ?? "";
    const reply = `echo: ${text}`;
    const mid = Math.ceil(reply.length / 2);
    const chunks = [reply.slice(0, mid), reply.slice(mid)];
    // stream chunks with a tick between them so the bridge's chunk path is exercised
    let i = 0;
    const push = () => {
      if (cancelled) {
        send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } });
        return;
      }
      if (i < chunks.length) {
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: chunks[i] },
            },
          },
        });
        i++;
        setTimeout(push, 5);
      } else {
        send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      }
    };
    setTimeout(push, 5);
    return;
  }
  if (method === "session/cancel") {
    cancelled = true;
    return;
  }
  if (id !== undefined) {
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `unknown method ${method}` } });
  }
});
