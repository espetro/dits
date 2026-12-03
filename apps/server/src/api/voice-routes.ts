import { Hono } from "hono";
import type { Context } from "hono";
import * as v from "valibot";
import { SpeechRequestSchema, TranscriptionResponseSchema } from "@di/shared";
import { vValidator } from "@hono/valibot-validator";
import { apiError } from "./errors";
import { decodeWav, encodeWav, resamplePcm16 } from "../voice/stt";
import { createTtsFromConfig } from "../voice/tts";
import type { Config } from "@di/shared";
import { metrics } from "../metrics";
import { logEvent } from "../log";
import {
  builtinModelsDir,
  builtinModelsStatus,
  builtinPullProgress,
  clearBuiltinModels,
  ensureBuiltinModels,
} from "../voice/builtin/models.ts";

/** The slice of a tts adapter the test route needs: text in, pcm16 mono 24k out. */
export interface TtsTestPort {
  synthesizeToPcm(text: string, opts?: { signal?: AbortSignal }): Promise<Uint8Array>;
}

/** The slice of a stt adapter the test route needs: pcm16le mono 16k in, text out. */
export interface SttTestPort {
  transcribePcm(pcm: Uint8Array, opts?: { signal?: AbortSignal }): Promise<string>;
}

const STT_TEST_RATE = 16_000;
/** ~30s of 16k pcm16 mono; the settings test records ~6s. */
const STT_TEST_MAX_BYTES = STT_TEST_RATE * 2 * 30;

const TTS_TEST_RATE = 24_000;
const TTS_TEST_MAX_CHARS = 280;

export interface VoiceModelResolver {
  dataDir: string;
  /** Resolve effective voice providers per request so settings edits apply. */
  resolve: () => Promise<{
    providers: { stt: "remote" | "builtin"; tts: "remote" | "builtin" };
    /** lazily builds the configured tts adapter for POST /voice/tts-test and /audio/speech. */
    tts?: () => TtsTestPort;
    /** lazily builds the configured stt adapter for POST /voice/stt-test and /audio/transcriptions. */
    stt?: () => SttTestPort;
    /** effective config (yaml + stored settings) for contract overrides. */
    effective?: Config;
  }>;
}

export interface VoiceRoutesOptions {
  voiceModels: VoiceModelResolver;
}

/**
 * Voice-facing /v1 routes: the OpenAI-compatible audio contract
 * (/audio/speech, /audio/transcriptions — always on, doubles as the agent
 * test surface) and builtin model management (/voice/models*, tts/stt-test).
 */
export function voiceRoutes(opts: VoiceRoutesOptions): Hono {
  const api = new Hono();
  const voiceModels = opts.voiceModels;

  const status = async () => {
    const resolved = await voiceModels.resolve();
    return {
      providers: resolved.providers,
      models: await builtinModelsStatus(voiceModels.dataDir),
      dir: builtinModelsDir(voiceModels.dataDir),
      download: builtinPullProgress(),
    };
  };

  /** Decode a request body (wav or L16) into 16k mono pcm16 for the stt port. */
  const decodeRequestAudio = async (
    c: Context,
  ): Promise<{ pcm?: Uint8Array; error?: Response }> => {
    const raw = new Uint8Array(await c.req.arrayBuffer().catch(() => new ArrayBuffer(0)));
    if (raw.byteLength === 0)
      return {
        error: apiError(c, { status: 400, code: "stt_bad_audio", message: "audio required" }),
      };
    const type = (c.req.header("content-type") ?? "").toLowerCase();
    if (type.startsWith("audio/l16")) {
      if (raw.byteLength > STT_TEST_MAX_BYTES)
        return {
          error: apiError(c, {
            status: 413,
            code: "stt_bad_audio",
            message: "audio too long",
          }),
        };
      return { pcm: raw };
    }
    try {
      const wav = decodeWav(raw);
      if (wav.bitsPerSample !== 16 || wav.channels !== 1)
        return {
          error: apiError(c, {
            status: 400,
            code: "stt_bad_audio",
            message: "wav must be 16-bit mono",
          }),
        };
      const pcm = resamplePcm16(wav.data, wav.sampleRate, STT_TEST_RATE);
      if (pcm.byteLength > STT_TEST_MAX_BYTES)
        return {
          error: apiError(c, {
            status: 413,
            code: "stt_bad_audio",
            message: "audio too long",
          }),
        };
      return { pcm };
    } catch (err) {
      return {
        error: apiError(c, {
          status: 400,
          code: "stt_bad_audio",
          message: err instanceof Error ? err.message : String(err),
        }),
      };
    }
  };

  /** Builtin providers need their model pack; remote providers are always ready. */
  const requireVoiceModel = async (
    c: Context,
    kind: "stt" | "tts",
  ): Promise<Response | undefined> => {
    const resolved = await voiceModels.resolve();
    if (resolved.providers[kind] !== "builtin") return undefined;
    const models = await builtinModelsStatus(voiceModels.dataDir);
    if (models[kind].installed) return undefined;
    return apiError(c, {
      status: 409,
      code: `${kind}_model_missing`,
      message: `${kind} model not downloaded yet`,
      diCode: "DI_VOICE_MODEL_MISSING",
    });
  };

  /**
   * Agent mouth: text -> wav through the configured TTS. OpenAI speech
   * shape; this is also how a non-multimodal agent generates audio to feed
   * back into /v1/audio/transcriptions.
   */
  api.post("/audio/speech", vValidator("json", SpeechRequestSchema), async (c) => {
    const body = c.req.valid("json");
    metrics.increment("audio.speech.requests");
    const startedAt = Date.now();
    const missing = await requireVoiceModel(c, "tts");
    if (missing) return missing;
    const resolved = await voiceModels.resolve();
    const effective = resolved.effective;
    const tts =
      body.model === undefined && body.voice === undefined
        ? resolved.tts?.()
        : effective
          ? createTtsFromConfig(
              {
                ...effective,
                tts: {
                  ...effective.tts,
                  model: body.model ?? effective.tts.model,
                  voice: body.voice ?? effective.tts.voice,
                },
              },
              { events: undefined },
            )
          : undefined;
    if (!tts)
      return apiError(c, {
        status: 503,
        code: "tts_test_off",
        message: "tts is not configured",
      });
    try {
      const pcm = await tts.synthesizeToPcm(body.input, { signal: c.req.raw.signal });
      if (pcm.byteLength === 0)
        return apiError(c, {
          status: 502,
          code: "tts_empty",
          message: "tts returned no audio",
        });
      const wav = encodeWav([pcm], { sampleRate: TTS_TEST_RATE, channels: 1 });
      metrics.observe("audio.speech.latency_ms", Date.now() - startedAt);
      logEvent({
        event: "tts.synthesized",
        bytes: pcm.byteLength,
        latency_ms: Date.now() - startedAt,
      });
      return new Response(new Uint8Array(wav), {
        headers: {
          "content-type": "audio/wav",
          "x-synth-ms": String(Math.round(Date.now() - startedAt)),
          "access-control-expose-headers": "x-synth-ms",
        },
      });
    } catch (err) {
      metrics.increment("audio.speech.failures");
      return apiError(c, {
        status: 502,
        code: "tts_failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  /**
   * Agent ears: wav -> text through the configured STT. Accepts multipart
   * (OpenAI `file` field) or a raw wav/L16 body. `?whole=true` (or a `whole`
   * form field) marks a complete utterance; the buffered port already
   * transcribes whole utterances, so the flag is accepted for compatibility.
   */
  api.post("/audio/transcriptions", async (c) => {
    metrics.increment("audio.transcriptions.requests");
    const startedAt = Date.now();
    const contentType = (c.req.header("content-type") ?? "").toLowerCase();
    let pcm: Uint8Array | undefined;
    if (contentType.includes("multipart/form-data")) {
      const form = await c.req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) {
        return apiError(c, {
          status: 400,
          code: "stt_bad_audio",
          message: "audio required (multipart field: file)",
        });
      }
      try {
        const wav = decodeWav(new Uint8Array(await file.arrayBuffer()));
        if (wav.bitsPerSample !== 16 || wav.channels !== 1)
          return apiError(c, {
            status: 400,
            code: "stt_bad_audio",
            message: "wav must be 16-bit mono",
          });
        pcm = resamplePcm16(wav.data, wav.sampleRate, STT_TEST_RATE);
      } catch (err) {
        return apiError(c, {
          status: 400,
          code: "stt_bad_audio",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    } else {
      const decoded = await decodeRequestAudio(c);
      if (decoded.error) return decoded.error;
      pcm = decoded.pcm;
    }
    if (!pcm || pcm.byteLength === 0)
      return apiError(c, { status: 400, code: "stt_bad_audio", message: "audio required" });
    const missing = await requireVoiceModel(c, "stt");
    if (missing) return missing;
    const resolved = await voiceModels.resolve();
    const stt = resolved.stt?.();
    if (!stt)
      return apiError(c, { status: 503, code: "stt_test_off", message: "stt is not configured" });
    try {
      const text = (await stt.transcribePcm(pcm, { signal: c.req.raw.signal })).trim();
      metrics.observe("audio.transcriptions.latency_ms", Date.now() - startedAt);
      logEvent({
        event: "stt.transcribed",
        bytes: pcm.byteLength,
        text_length: text.length,
        latency_ms: Date.now() - startedAt,
      });
      return c.json(v.parse(TranscriptionResponseSchema, { text }));
    } catch (err) {
      metrics.increment("audio.transcriptions.failures");
      return apiError(c, {
        status: 502,
        code: "stt_failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  api.get("/voice/models", async (c) => c.json(await status()));

  api.post("/voice/models/pull", async (c) => {
    const resolved = await voiceModels.resolve();
    const ids = (["stt", "tts"] as const).filter((k) => resolved.providers[k] === "builtin");
    if (ids.length === 0)
      return apiError(c, {
        status: 400,
        code: "bad_request",
        message: "no builtin providers",
      });
    // idempotent: shares the inflight run with the boot warm / lazy boot
    await ensureBuiltinModels(voiceModels.dataDir, { modelIds: ids });
    return c.json(await status());
  });

  // desktop tts test: really synthesizes through the configured server
  // layer (builtin kitten or remote endpoint) so the settings Test button
  // measures the same path an interview uses
  api.post("/voice/tts-test", async (c) => {
    const resolved = await voiceModels.resolve();
    if (!resolved.tts)
      return apiError(c, {
        status: 503,
        code: "tts_test_off",
        message: "tts test unavailable",
      });
    const body = (await c.req.json().catch(() => ({}))) as { text?: unknown };
    const text = typeof body.text === "string" ? body.text.trim().slice(0, TTS_TEST_MAX_CHARS) : "";
    if (!text)
      return apiError(c, {
        status: 400,
        code: "tts_test_bad_text",
        message: "text required",
      });
    const startedAt = performance.now();
    try {
      const pcm = await resolved.tts().synthesizeToPcm(text, { signal: c.req.raw.signal });
      if (pcm.byteLength === 0)
        return apiError(c, {
          status: 502,
          code: "tts_empty",
          message: "tts returned no audio",
        });
      const wav = encodeWav([pcm], { sampleRate: TTS_TEST_RATE, channels: 1 });
      return new Response(new Uint8Array(wav), {
        headers: {
          "content-type": "audio/wav",
          "x-synth-ms": String(Math.round(performance.now() - startedAt)),
          "access-control-expose-headers": "x-synth-ms",
        },
      });
    } catch (err) {
      return apiError(c, {
        status: 502,
        code: "tts_failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // desktop stt test: transcribes a captured sample through the configured
  // server layer (builtin sherpa or remote whisper). Body is a wav, or raw
  // pcm16le mono 16k with content-type audio/L16.
  api.post("/voice/stt-test", async (c) => {
    const resolved = await voiceModels.resolve();
    if (!resolved.stt)
      return apiError(c, {
        status: 503,
        code: "stt_test_off",
        message: "stt test unavailable",
      });
    const decoded = await decodeRequestAudio(c);
    if (decoded.error) return decoded.error;
    // never trigger a multi-hundred-MB model pull from a test click
    if (resolved.providers.stt === "builtin") {
      const missing = await requireVoiceModel(c, "stt");
      if (missing) return missing;
    }
    const startedAt = performance.now();
    try {
      const text = (
        await resolved.stt().transcribePcm(decoded.pcm!, { signal: c.req.raw.signal })
      ).trim();
      return c.json({ text, ms: Math.round(performance.now() - startedAt) });
    } catch (err) {
      return apiError(c, {
        status: 502,
        code: "stt_failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  api.delete("/voice/models", async (c) => {
    await clearBuiltinModels(voiceModels.dataDir);
    return c.json(await status());
  });

  return api;
}
