// spike: prove the full v1 golden path headlessly
// ACP agent (claude code via zed adapter) as the brain,
// turn-based voice loop shape (capture->VAD->STT->[brain]->TTS) simulated with text.
// run: bun spikes/acp-voice/spike.ts
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const ADAPTER = ["bun", "x", "@zed-industries/claude-code-acp"];

interface Pending {
  resolve: (v: any) => void;
}
const pending = new Map<number, Pending>();
let nextId = 1;
const updates: any[] = [];

const proc = spawn(ADAPTER[0], ADAPTER.slice(1), { stdio: ["pipe", "pipe", "pipe"] });
const rl = createInterface({ input: proc.stdout! });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && (msg.result || msg.error)) {
    pending.get(msg.id)?.resolve(msg);
    pending.delete(msg.id);
  } else if (msg.method) {
    updates.push(msg);
    if (msg.method === "session/update") {
      const u = msg.params?.update;
      if (u?.sessionUpdate === "agent_message_chunk") {
        process.stdout.write("[chunk] " + (u.content?.text ?? "").slice(0, 120) + "\n");
      }
    }
  }
});
proc.stderr!.on("data", (d) => process.stderr.write("[agent-err] " + d));

function call(method: string, params: any): Promise<any> {
  const id = nextId++;
  proc.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve });
    setTimeout(() => reject(new Error("timeout: " + method)), 60_000);
  });
}
function notify(method: string, params: any) {
  proc.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}

async function main() {
  const init = await call("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
  });
  console.log("initialized:", init.result.agentInfo?.name);

  const session = await call("session/new", {
    cwd: "/tmp",
    mcpServers: [],
  });
  const sessionId = session.result.sessionId;
  console.log("session:", sessionId);

  // simulate a spoken user turn (this text would come from STT)
  const userUtterance =
    "You are a mock interviewer. Ask me exactly one short question about TypeScript generics. Do not use tools.";
  console.log("[user]", userUtterance);
  const turn = await call("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text: userUtterance }],
  });
  const chunks = updates
    .filter((m) => m.params?.sessionId === sessionId)
    .flatMap((m) =>
      m.params.update?.sessionUpdate === "agent_message_chunk"
        ? [m.params.update.content?.text ?? ""]
        : [],
    );
  console.log("[agent full reply]", chunks.join(""));
  console.log("[stopReason]", turn.result?.stopReason);

  // second turn: proves multi-turn conversation state lives in the agent session
  const turn2 = await call("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text: "Now answer your own question in one sentence." }],
  });
  const chunks2 = updates
    .filter(
      (m) =>
        m.params?.sessionId === sessionId &&
        m.params.update?.sessionUpdate === "agent_message_chunk",
    )
    .map((m) => m.params.update.content?.text ?? "")
    .slice(chunks.length); // crude: only tail matters, print joined tail
  console.log("[agent reply 2 tail]", chunks2.join("").slice(-300));
  console.log("[stopReason 2]", turn2.result?.stopReason);

  notify("session/cancel", { sessionId });
  proc.kill();
  console.log("SPIKE OK: acp brain, multi-turn, streamed chunks");
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error("SPIKE FAIL", e);
    proc.kill();
    process.exit(1);
  },
);
