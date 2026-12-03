import * as v from "valibot";
import { AUDIO_HEADER_BYTES, VoiceServerMessageSchema } from "@di/shared/voice";
import type { TtsMessage, VoiceServerMessage } from "@di/shared/voice";
import type { Turn } from "@di/shared/session";
import { startCapture } from "./capture";
import type { MicCapture } from "./capture";
import { createPcmPlayer } from "./pcm-player";
import { pushMicLevel } from "./levels";
import type { PcmPlayer } from "./pcm-player";
import { createVadGate } from "./vad";
import type { VadGate } from "./vad";
import { WS_OPEN_TIMEOUT_MS } from "../timeouts";
import { DiError } from "../errors";
import { envNum } from "../env";

/**
 * SpeechDriver: the transport-facing voice interface. Both server-driver
 * (WS + Web Audio) and browser-driver (Web Speech API) implement it; turns
 * always land via the existing REST API so transcripts/reports are identical.
 */
export interface SpeechDriver {
  start(): Promise<void>;
  stop(): Promise<void>;
  setMuted(muted: boolean): void;
  readonly status: "idle" | "connecting" | "connected" | "reconnecting" | "error";
  readonly agentSpeaking: boolean;
  /**
   * Error sink; the route assigns this. Implementations pass a stable code
   * (`errors.voice.*` key suffix), never user-facing prose — the toast layer
   * maps it via `codeMessage`. readonly in the interface, mutable on impls.
   */
  onError: (message: string) => void;
  /** reconnect attempt started after an unexpected close (p0.1) */
  onReconnecting: (attempt: number) => void;
  /** rebuild the transport and inputs after a failure; model handles stay cached */
  restart(): Promise<void>;
  /** typed composer input — same turn pipeline as speech on both drivers */
  sendText(text: string): void;
  /** user-initiated interruption of agent playback; no-op when the agent is silent */
  interrupt?(): void;
  /** driver-specific state machine events, surfaced for the route UI */
  events: {
    onSpeechStart?: () => void;
    onSpeechEnd?: (text: string) => void;
    onUserTurn?: (turn: Turn) => void;
    onAgentTurn?: (turn: Turn) => void;
    onAgentStart?: () => void;
    onAgentDone?: () => void;
    /** server pushed a current-question update (update_question tool) */
    onQuestion?: (question: { text: string; hints: string[] }) => void;
  };
}

const API_BASE = (import.meta.env.VITE_DI_API_BASE as string | undefined) ?? "";

/** Build the voice WS URL from the page origin + API base override. */
export function voiceWsUrl(sessionId: string): string {
  const originOverride =
    API_BASE && /^https?:/.test(API_BASE) ? API_BASE.replace(/^http/, "ws") : null;
  if (originOverride) return `${originOverride}/v1/sessions/${sessionId}/voice`;
  const proto = typeof location !== "undefined" && location.protocol === "https:" ? "wss" : "ws";
  const host = typeof location !== "undefined" ? location.host : "localhost";
  return `${proto}://${host}${API_BASE}/v1/sessions/${sessionId}/voice`;
}

/**
 * Map a capture/vad boot failure to its stable error code. getUserMedia
 * NotAllowedError means the permission was denied; NotFoundError/
 * NotReadableError mean no usable mic; everything else is a generic
 * capture failure (vad model load, worklet, etc.).
 */
function micFailureCode(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "voice.micDenied";
  if (name === "NotFoundError" || name === "NotReadableError" || name === "OverconstrainedError")
    return "voice.micUnavailable";
  if (name === "DiError" && err instanceof DiError) return err.code;
  return "voice.mic";
}

function decodeB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 4-byte big-endian seq + PCM16 payload, per packages/shared/src/voice.ts. */
function frameAudio(seq: number, pcm: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(AUDIO_HEADER_BYTES + pcm.byteLength);
  const view = new DataView(buf);
  view.setUint32(0, seq, false);
  new Uint8Array(buf, AUDIO_HEADER_BYTES).set(pcm);
  return buf;
}

export interface ServerDriverDeps {
  WebSocketCtor?: new (url: string) => WebSocket;
  capture?: () => Promise<MicCapture>;
  player?: PcmPlayer;
  vad?: (opts: {
    onSpeechStart: () => void;
    onSpeechEnd: (audio: Float32Array) => void;
  }) => Promise<VadGate>;
}

/**
 * WS voice driver: mic capture (16k PCM16) -> client VAD utterances -> binary
 * frames to the server; server tts chunks -> PcmPlayer (24k); barge-in sends
 * interrupt and kills scheduled playback.
 */
const MAX_RECONNECT_ATTEMPTS = 5;
const RECONNECT_BASE_MS = envNum("VITE_VOICE_RECONNECT_BASE_MS", 1_000);
const RECONNECT_CAP_MS = envNum("VITE_VOICE_RECONNECT_CAP_MS", 15_000);

export class ServerVoiceDriver implements SpeechDriver {
  status: SpeechDriver["status"] = "idle";
  agentSpeaking = false;
  onError: (message: string) => void = () => undefined;
  onReconnecting: (attempt: number) => void = () => undefined;
  events: SpeechDriver["events"] = {};

  private ws: WebSocket | null = null;
  private capture: MicCapture | null = null;
  private vad: VadGate | null = null;
  private player: PcmPlayer;
  private seq = 0;
  private muted = false;
  private speaking = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private pendingText: string[] = [];
  /** Mic/vad failed: socket alive for typed turns + tts, no capture. */
  textOnly = false;

  constructor(
    private readonly sessionId: string,
    private readonly deps: ServerDriverDeps = {},
  ) {
    this.player = deps.player ?? createPcmPlayer();
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.connectAndListen();
  }

  async restart(): Promise<void> {
    this.stopped = false;
    this.clearReconnectTimer();
    this.reconnectAttempt = 0;
    this.textOnly = false;
    await this.teardown();
    this.status = "idle";
    await this.connectAndListen();
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async teardown(): Promise<void> {
    this.capture?.onFrame(() => undefined);
    await this.capture?.stop();
    this.capture = null;
    await this.vad?.destroy();
    this.vad = null;
    this.player.stop();
    this.ws?.close();
    this.ws = null;
    this.agentSpeaking = false;
    this.speaking = false;
  }

  /** exp backoff 1s, 2s, 4s ... capped at 15s with jitter; give up after 5. */
  private scheduleReconnect(): void {
    if (this.stopped) return;
    if (this.reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
      this.status = "error";
      this.onError("voice.reconnectExhausted");
      return;
    }
    this.reconnectAttempt += 1;
    this.onReconnecting(this.reconnectAttempt);
    const backoff = Math.min(
      RECONNECT_CAP_MS,
      RECONNECT_BASE_MS * 2 ** (this.reconnectAttempt - 1),
    );
    const delay = backoff / 2 + Math.random() * (backoff / 2);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectAndListen().catch(() => this.scheduleReconnect());
    }, delay);
  }

  private async connectAndListen(): Promise<void> {
    this.status = "connecting";
    const WS = this.deps.WebSocketCtor ?? (globalThis.WebSocket as new (url: string) => WebSocket);
    const ws = new WS(voiceWsUrl(this.sessionId));
    this.ws = ws;
    this.agentSpeaking = false;

    // unexpected close after connect kicks off the reconnect loop (p0.1)
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        ws.close();
        reject(new DiError("voice.socketTimeout"));
      }, WS_OPEN_TIMEOUT_MS);
      const settle = (fn: () => void) => {
        clearTimeout(timeout);
        fn();
      };
      ws.onopen = () => settle(() => resolve());
      ws.onerror = () => settle(() => reject(new DiError("voice.socket")));
      ws.onclose = () => {
        if (this.status === "connected") {
          this.status = "reconnecting";
          this.agentSpeaking = false;
          this.scheduleReconnect();
        }
      };
    });

    ws.onmessage = (ev: MessageEvent) => this.handleMessage(ev);

    // vad gates utterances; speech start during agent playback is barge-in.
    const vadFactory = this.deps.vad ?? ((opts) => createVadGate(opts));
    try {
      this.vad = await vadFactory({
        onSpeechStart: () => {
          this.speaking = true;
          this.events.onSpeechStart?.();
          if (this.agentSpeaking) {
            this.player.stop();
            this.sendJson({ t: "interrupt" });
          }
        },
        onSpeechEnd: (audio) => {
          this.speaking = false;
          // audio is not transcribed client-side; the server transcribed the
          // streamed frames. non-empty placeholder so the FSM advances to
          // thinking instead of the empty-transcript path back to listening;
          // the real transcript arrives later as user_transcript.
          void audio;
          this.sendJson({ t: "utterance_end" });
          this.events.onSpeechEnd?.("");
        },
      });

      const captureFactory = this.deps.capture ?? (() => startCapture());
      const capture = await captureFactory();
      this.capture = capture;
    } catch (err) {
      // Mic capture or the vad model failed. The socket and the player are
      // still healthy, so keep them: the session degrades to text-only
      // (typed turns still reach the agent and still get spoken) instead of
      // dying with a dead socket and a silent transcript-only fallback.
      const code = micFailureCode(err);
      this.capture?.onFrame(() => undefined);
      await this.capture?.stop().catch(() => undefined);
      this.capture = null;
      await this.vad?.destroy().catch(() => undefined);
      this.vad = null;
      this.speaking = false;
      this.textOnly = true;
      this.status = "connected";
      this.reconnectAttempt = 0;
      for (const text of this.pendingText.splice(0)) this.sendJson({ t: "text", text });
      this.onError(code);
      return;
    }
    this.status = "connected";
    this.reconnectAttempt = 0;
    for (const text of this.pendingText.splice(0)) this.sendJson({ t: "text", text });
    this.capture.onLevel?.((rms) => pushMicLevel(rms));

    this.capture.onFrame((pcm16) => {
      this.vad?.processFrame(pcm16);
      if (!this.speaking || this.muted) return; // only stream during an utterance
      this.sendBinary(frameAudio(this.seq++, pcm16));
    });
  }

  private handleMessage(ev: MessageEvent) {
    if (typeof ev.data !== "string") {
      // binary tts frame: strip the 4-byte seq header
      const bytes = new Uint8Array(ev.data as ArrayBuffer);
      this.player.write(bytes.subarray(AUDIO_HEADER_BYTES));
      return;
    }
    const parsed = v.safeParse(VoiceServerMessageSchema, JSON.parse(ev.data));
    if (!parsed.success) return;
    const msg = parsed.output as VoiceServerMessage;
    switch (msg.t) {
      case "agent_speaking":
        this.agentSpeaking = msg.on;
        if (msg.on) this.events.onAgentStart?.();
        else this.events.onAgentDone?.();
        break;
      case "user_transcript":
        this.events.onUserTurn?.(msg.turn);
        break;
      case "agent_transcript":
        this.events.onAgentTurn?.(msg.turn);
        break;
      case "tts":
        this.player.write(decodeB64(msg.pcm));
        if ((msg as TtsMessage).final && !this.agentSpeaking) this.events.onAgentDone?.();
        break;
      case "question":
        this.events.onQuestion?.({ text: msg.question, hints: msg.hints });
        break;
      case "error":
        // server error text is english-only detail: log it, surface the code
        console.error("[voice] server error:", msg.message);
        this.onError("voice.server");
        break;
    }
  }

  interrupt(): void {
    if (!this.agentSpeaking) return;
    this.player.stop();
    this.sendJson({ t: "interrupt" });
  }

  sendText(text: string): void {
    // The composer accepts input while the socket/capture pipeline is still
    // starting or reconnecting; hold those turns instead of dropping them.
    if (this.ws?.readyState === WebSocket.OPEN && this.status === "connected") {
      this.sendJson({ t: "text", text });
    } else {
      this.pendingText.push(text);
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.capture?.setMuted(muted);
    this.sendJson({ t: "mute", muted });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.pendingText = [];
    this.clearReconnectTimer();
    this.capture?.onFrame(() => undefined);
    await this.capture?.stop();
    this.capture = null;
    await this.vad?.destroy();
    this.vad = null;
    this.player.stop();
    this.ws?.close();
    this.ws = null;
    this.status = "idle";
    this.agentSpeaking = false;
  }

  private sendJson(msg: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private sendBinary(buf: ArrayBuffer) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(buf);
  }
}
