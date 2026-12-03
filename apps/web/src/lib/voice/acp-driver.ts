import * as v from "valibot";
import { AcpServerMessageSchema } from "@di/shared/acp";
import type { AcpServerMessage } from "@di/shared/acp";
import type { Turn } from "@di/shared/session";
import { DiError } from "../errors";
import { API_BASE } from "../runtime";
import { WS_OPEN_TIMEOUT_MS } from "../timeouts";
import { cutSentences } from "@di/shared";
import { startCapture } from "./capture";
import type { MicCapture } from "./capture";
import { createVadGate } from "./vad";
import type { VadGate } from "./vad";
import { resolveInstalledVoiceEngines } from "./engines";
import { EndpointStt, WasmStt } from "../stt";
import type { SttEngine } from "../stt/port";
import { $providerProfile } from "../runtime";
import type { SpeechDriver } from "./server-driver";

/**
 * ACP bridge driver: the browser owns the audio (capture -> VAD -> STT ->
 * TTS) and the di server owns the brain (an ACP agent subprocess). The
 * driver sends finished user utterances as text over the ACP websocket and
 * receives the agent's reply as streamed chunks; the reply is spoken
 * locally with the browser TTS.
 *
 * The server never sees audio: the STT result is the only thing that
 * crosses the wire.
 */

export function acpWsUrl(sessionId: string): string {
  const originOverride =
    API_BASE && /^https?:/.test(API_BASE) ? API_BASE.replace(/^http/, "ws") : null;
  if (originOverride) return `${originOverride}/v1/sessions/${sessionId}/acp`;
  const proto = typeof location !== "undefined" && location.protocol === "https:" ? "wss" : "ws";
  const host = typeof location !== "undefined" ? location.host : "localhost";
  return `${proto}://${host}${API_BASE}/v1/sessions/${sessionId}/acp`;
}

/** Speak the agent reply through the browser's speech synthesis. */
export interface AcpSpeaker {
  speak(text: string): Promise<void>;
  cancel(): void;
}

export interface AcpDriverDeps {
  WebSocketCtor?: new (url: string) => WebSocket;
  speaker?: AcpSpeaker;
  /** mic capture factory (test seam) */
  capture?: () => Promise<MicCapture>;
  /** vad factory (test seam) */
  vad?: (opts: {
    onSpeechStart: () => void;
    onSpeechEnd: (audio: Float32Array) => void;
  }) => Promise<VadGate>;
  /** stt engine factory (test seam) */
  stt?: (engine: SttEngineKind) => SttEngine;
}

/** Which stt engine the ACP driver resolved for this session. */
export type SttEngineKind = "wasm" | "endpoint" | "builtin";

/** The subset of the Web Speech API the ACP driver uses. */
interface RecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort?(): void;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string; confidence?: number };
  }>;
}

type RecognitionCtor = new () => RecognitionLike;

/** speechSynthesis-backed speaker; resolves when the utterance ends. */
export function browserSpeaker(): AcpSpeaker {
  const synth = globalThis.speechSynthesis ?? null;
  return {
    speak(text: string): Promise<void> {
      if (!synth) return Promise.resolve();
      return new Promise((resolve) => {
        const utter = new SpeechSynthesisUtterance(text);
        utter.onend = () => resolve();
        utter.onerror = () => resolve();
        synth.speak(utter);
      });
    },
    cancel(): void {
      synth?.cancel();
    },
  };
}

export class AcpVoiceDriver implements SpeechDriver {
  status: SpeechDriver["status"] = "idle";
  agentSpeaking = false;
  onError: (message: string) => void = () => undefined;
  onReconnecting: (attempt: number) => void = () => undefined;
  events: SpeechDriver["events"] = {};

  private ws: WebSocket | null = null;
  private speaker: AcpSpeaker;
  /** sentence queue for the streamed reply */
  private pending = "";
  private speaking = false;
  private stopped = false;
  /** true once the bridge reported ready */
  private ready = false;
  private capture: MicCapture | null = null;
  private vad: VadGate | null = null;
  private muted = false;
  /** transcription of the current utterance, from the browser stt engine */
  private transcript = "";
  private stt: SttEngine | null = null;
  private sttKind: SttEngineKind = "builtin";
  /** builtin (Web Speech) recognition; null when an engine stt is in use. */
  private recognition: RecognitionLike | null = null;
  /** text of the current utterance, accumulated from recognition finals */
  private recognitionText = "";

  constructor(
    private readonly sessionId: string,
    private readonly deps: AcpDriverDeps = {},
  ) {
    this.speaker = deps.speaker ?? browserSpeaker();
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.connect();
  }

  async restart(): Promise<void> {
    this.stopped = false;
    this.ws?.close();
    this.ws = null;
    this.status = "idle";
    await this.connect();
  }

  private async connect(): Promise<void> {
    this.status = "connecting";
    const WS = this.deps.WebSocketCtor ?? (globalThis.WebSocket as new (url: string) => WebSocket);
    const ws = new WS(acpWsUrl(this.sessionId));
    this.ws = ws;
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
    });
    ws.onmessage = (ev) => this.handleMessage(ev);
    ws.onclose = () => {
      if (this.stopped) return;
      this.status = "reconnecting";
      this.ready = false;
    };
    // mic + vad + stt: the browser owns audio; utterances are transcribed
    // client-side and sent as finished text over the ACP bridge.
    this.sttKind = await this.resolveSttKind();
    if (this.sttKind === "builtin") this.startBuiltinRecognition();
    const sttEngine = this.deps.stt?.(this.sttKind) ?? this.createStt();
    if (sttEngine) {
      try {
        await sttEngine.start({
          onFinal: (text) => this.onTranscriptFinal(text),
          onInterim: () => undefined,
          onSpeechStart: () => {
            this.transcript = "";
            this.events.onSpeechStart?.();
            if (this.agentSpeaking) this.interrupt();
          },
        });
        this.stt = sttEngine;
      } catch (err) {
        console.error("[acp] stt engine failed:", err);
        this.onError("voice.stt");
      }
    }
    try {
      const vadFactory = this.deps.vad ?? ((opts) => createVadGate(opts));
      this.vad = await vadFactory({
        onSpeechStart: () => {
          this.transcript = "";
          this.events.onSpeechStart?.();
          if (this.agentSpeaking) this.interrupt();
        },
        onSpeechEnd: () => {
          // wasm stt flushes onSpeechEnd -> onFinal; builtin recognition
          // emits its own finals, so a flush here just re-checks the buffer
          void this.stt?.flush().then(() => this.flushUtterance());
        },
      });
      const captureFactory = this.deps.capture ?? (() => startCapture());
      this.capture = await captureFactory();
      this.capture.onFrame((pcm16) => this.vad?.processFrame(pcm16));
      this.capture.onFloat32Frame?.((samples) => this.stt?.feed(samples));
      this.status = "connected";
    } catch (err) {
      // mic/vad failure: text-first degradation (same as the server driver)
      console.error("[acp] capture failed:", err);
      this.status = "connected";
      this.onError("voice.mic");
    }
  }

  /** Engine pick mirrors the browser driver's resolution chain. */
  private async resolveSttKind(): Promise<SttEngineKind> {
    if (this.deps.stt) return "builtin";
    const engines = await resolveInstalledVoiceEngines().catch(() => ({ stt: "builtin" as const }));
    return engines.stt;
  }

  private createStt(): SttEngine | null {
    if (this.sttKind === "wasm") return new WasmStt();
    const endpoint = $providerProfile.get()?.stt;
    if (this.sttKind === "endpoint" && endpoint) return new EndpointStt(endpoint);
    return null; // builtin: recognition wired in startBuiltinRecognition()
  }

  /**
   * Builtin v0 path: Web Speech SpeechRecognition. Finals are appended to
   * the utterance buffer; vad speech-end (or a final directly) flushes the
   * buffer as one user turn. Errors degrade to text-first.
   */
  private startBuiltinRecognition(): void {
    const w = globalThis as unknown as {
      SpeechRecognition?: RecognitionCtor;
      webkitSpeechRecognition?: RecognitionCtor;
    };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) {
      this.onError("voice.sttUnsupported");
      return;
    }
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language ?? "en-US";
    rec.onresult = (ev) => {
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const result = ev.results[i];
        if (!result?.isFinal) continue;
        const text = result[0]?.transcript.trim() ?? "";
        if (!text || this.muted) continue;
        this.recognitionText = `${this.recognitionText} ${text}`.trim();
        // a final is a natural utterance boundary for dictation-style input
        this.onTranscriptFinal(this.recognitionText);
        this.recognitionText = "";
      }
    };
    rec.onerror = (ev) => {
      const kind = ev.error ?? "";
      if (kind === "not-allowed" || kind === "audio-capture" || kind === "service-not-allowed") {
        this.onError(kind === "not-allowed" ? "voice.micDenied" : "voice.micUnavailable");
      }
    };
    rec.onend = () => {
      // continuous mode ends on silence in some builds; restart while active
      if (this.status === "connected" && !this.stopped && this.recognition === rec) {
        setTimeout(() => {
          if (this.status !== "connected" || this.stopped || this.recognition !== rec) return;
          try {
            rec.start();
          } catch {
            // already started
          }
        }, 200);
      }
    };
    this.recognition = rec;
    try {
      rec.start();
    } catch {
      // already started
    }
  }

  /** Called by the stt engine (wired by createDriver) with each final. */
  onTranscriptFinal(text: string): void {
    this.transcript = text.trim();
    void this.flushUtterance();
  }

  private async flushUtterance(): Promise<void> {
    const text = this.transcript.trim();
    this.transcript = "";
    if (!text || this.muted) {
      this.events.onSpeechEnd?.("");
      return;
    }
    this.events.onSpeechEnd?.(text);
    this.sendText(text);
  }

  private handleMessage(ev: MessageEvent): void {
    if (typeof ev.data !== "string") return;
    let parsed: AcpServerMessage;
    try {
      parsed = v.parse(AcpServerMessageSchema, JSON.parse(ev.data));
    } catch {
      return;
    }
    switch (parsed.t) {
      case "status":
        if (parsed.state === "ready") {
          this.ready = true;
          this.status = "connected";
        } else if (parsed.state === "error") {
          this.status = "error";
          this.onError("voice.llm");
        }
        break;
      case "user_transcript":
        this.events.onUserTurn?.(parsed.turn);
        break;
      case "agent_chunk":
        this.enqueueChunk(parsed.text);
        break;
      case "agent_transcript":
        this.events.onAgentTurn?.(parsed.turn);
        break;
      case "error":
        console.error("[acp] bridge error:", parsed.message);
        this.onError("voice.llm");
        break;
    }
  }

  /** Streamed reply -> sentence queue -> local TTS. */
  private enqueueChunk(text: string): void {
    this.pending += text;
    const { sentences, rest } = cutSentences(this.pending);
    this.pending = rest;
    for (const sentence of sentences) void this.speak(sentence);
  }

  private async speak(sentence: string): Promise<void> {
    const trimmed = sentence.trim();
    if (!trimmed) return;
    if (!this.speaking) {
      this.speaking = true;
      this.agentSpeaking = true;
      this.events.onAgentStart?.();
    }
    try {
      await this.speaker.speak(trimmed);
    } catch (err) {
      console.error("[acp] tts failed:", err);
      this.onError("voice.tts");
    }
  }

  /** Flush the trailing partial sentence and finish the utterance. */
  async flush(): Promise<void> {
    const rest = this.pending.trim();
    this.pending = "";
    if (rest) await this.speak(rest);
    if (this.speaking) {
      this.speaking = false;
      this.agentSpeaking = false;
      this.events.onAgentDone?.();
    }
  }

  /** Send a finished user utterance to the bridge. */
  sendText(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ t: "user_turn", text: trimmed }));
    }
  }

  /** Same payload as sendText; the ACP bridge has one utterance shape. */
  sendUserTurn(text: string): void {
    this.sendText(text);
  }

  interrupt(): void {
    this.speaker.cancel();
    this.pending = "";
    if (this.speaking) {
      this.speaking = false;
      this.agentSpeaking = false;
      this.events.onAgentDone?.();
    }
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ t: "cancel" }));
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.capture?.setMuted(muted);
    if (muted) this.interrupt();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.ready = false;
    this.speaker.cancel();
    this.pending = "";
    this.speaking = false;
    this.agentSpeaking = false;
    const rec = this.recognition;
    this.recognition = null;
    try {
      if (rec?.abort) rec.abort();
      else rec?.stop();
    } catch {
      // teardown must not throw
    }
    void this.stt?.stop().catch(() => undefined);
    this.stt = null;
    this.capture?.onFrame(() => undefined);
    await this.capture?.stop().catch(() => undefined);
    this.capture = null;
    await this.vad?.destroy().catch(() => undefined);
    this.vad = null;
    this.ws?.close();
    this.ws = null;
    this.status = "idle";
  }
}
