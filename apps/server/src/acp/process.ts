import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

/**
 * ACP agent subprocess wrapper: newline-delimited JSON-RPC 2.0 over stdio.
 * One instance owns one agent process and one ACP session. The bridge
 * (bridge.ts) holds one per di session; the process is spawned lazily on
 * the first WS connect and kept alive across socket drops so the agent's
 * conversation state survives reconnects.
 */

export interface AcpAgentSpec {
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
}

export interface AcpSessionUpdate {
  sessionUpdate: string;
  content?: { type: string; text?: string };
  [key: string]: unknown;
}

export interface AcpPromptResult {
  stopReason?: string;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const REQUEST_TIMEOUT_MS = 120_000;

export class AcpAgentError extends Error {}

export class AcpAgentProcess {
  private proc: ReturnType<typeof spawn> | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private sessionId: string | undefined;
  private agentInfo: string | undefined;
  private exited = false;
  private exitError: Error | undefined;
  /** update listeners for the current prompt turn; cleared between turns. */
  private updateListeners = new Set<(update: AcpSessionUpdate) => void>();

  constructor(private readonly spec: AcpAgentSpec) {}

  get alive(): boolean {
    return this.proc !== undefined && !this.exited;
  }

  get agentName(): string | undefined {
    return this.agentInfo;
  }

  /** Spawn + initialize + session/new. Idempotent while alive. */
  async start(): Promise<void> {
    if (this.alive && this.sessionId) return;
    this.spawnProcess();
    const init = (await this.call("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
    })) as { agentInfo?: { name?: string; version?: string } };
    this.agentInfo = init.agentInfo?.name
      ? `${init.agentInfo.name}${init.agentInfo.version ? ` ${init.agentInfo.version}` : ""}`
      : undefined;
    const session = (await this.call("session/new", {
      cwd: this.spec.cwd ?? process.cwd(),
      mcpServers: [],
    })) as { sessionId: string };
    this.sessionId = session.sessionId;
  }

  private spawnProcess(): void {
    this.exited = false;
    this.exitError = undefined;
    const proc = spawn(this.spec.command, this.spec.args, {
      stdio: ["pipe", "pipe", "pipe"],
      cwd: this.spec.cwd,
      env: { ...process.env, ...this.spec.env },
    });
    this.proc = proc;
    const rl = createInterface({ input: proc.stdout! });
    rl.on("line", (line) => this.onLine(line));
    proc.stderr!.on("data", (d: Buffer) => {
      // agent logs are diagnostics only; never forwarded to the client
      process.stderr.write(`[acp-agent] ${d}`);
    });
    proc.on("error", (err) => this.onExit(new AcpAgentError(`spawn failed: ${err.message}`)));
    proc.on("exit", (code, signal) =>
      this.onExit(
        new AcpAgentError(`agent exited (code ${code ?? "null"}, signal ${signal ?? "null"})`),
      ),
    );
  }

  private onExit(err: Error): void {
    if (this.exited) return;
    this.exited = true;
    this.exitError = err;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
    this.updateListeners.clear();
  }

  private onLine(line: string): void {
    if (!line.trim()) return;
    let msg: {
      id?: number;
      method?: string;
      params?: { sessionId?: string; update?: AcpSessionUpdate };
      result?: unknown;
      error?: { message?: string };
    };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new AcpAgentError(msg.error.message ?? "agent error"));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method === "session/update" && msg.params?.update) {
      const update = msg.params.update;
      for (const listener of this.updateListeners) listener(update);
    }
  }

  private call(method: string, params: unknown): Promise<unknown> {
    if (!this.proc || this.exited) {
      return Promise.reject(this.exitError ?? new AcpAgentError("agent not running"));
    }
    const id = this.nextId++;
    const line = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
    this.proc.stdin!.write(line);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new AcpAgentError(`timeout waiting for ${method}`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
    });
  }

  private notify(method: string, params: unknown): void {
    if (!this.proc || this.exited) return;
    this.proc.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  /**
   * Run one prompt turn. `onChunk` receives agent_message_chunk text deltas
   * as they stream; resolves with the prompt result when the turn ends.
   */
  async prompt(text: string, onChunk: (text: string) => void): Promise<AcpPromptResult> {
    if (!this.sessionId) throw new AcpAgentError("session not started");
    const listener = (update: AcpSessionUpdate) => {
      if (update.sessionUpdate === "agent_message_chunk" && update.content?.text) {
        onChunk(update.content.text);
      }
    };
    this.updateListeners.add(listener);
    try {
      const result = (await this.call("session/prompt", {
        sessionId: this.sessionId,
        prompt: [{ type: "text", text }],
      })) as AcpPromptResult;
      return result;
    } finally {
      this.updateListeners.delete(listener);
    }
  }

  /** Cancel the in-flight prompt turn (barge-in). */
  cancel(): void {
    if (!this.sessionId) return;
    this.notify("session/cancel", { sessionId: this.sessionId });
  }

  /** Kill the subprocess; the ACP session dies with it. */
  dispose(): void {
    this.updateListeners.clear();
    if (this.proc && !this.exited) {
      this.proc.kill("SIGTERM");
    }
    this.proc = undefined;
    this.sessionId = undefined;
  }
}
