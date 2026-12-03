import * as v from "valibot";

/**
 * Audio contract (OpenAI-compatible shapes). These endpoints are the app's
 * TTS/STT plumbing AND the agent test surface: an agent validates the round
 * trip `transcribe(say(text)) ≈ text` with no browser and no audio device.
 * Not session-scoped; always on (not testMode-gated).
 */

/** POST /v1/audio/speech body (OpenAI speech shape). */
export const SpeechRequestSchema = v.object({
  /** provider model override; defaults to the configured tts model */
  model: v.optional(v.string()),
  /** provider voice override; defaults to the configured tts voice */
  voice: v.optional(v.string()),
  input: v.pipe(v.string(), v.minLength(1), v.maxLength(4096)),
  /** we only emit wav; other OpenAI formats are rejected with DI_BAD_REQUEST */
  response_format: v.optional(v.picklist(["wav"])),
});
export type SpeechRequest = v.InferOutput<typeof SpeechRequestSchema>;

/** POST /v1/audio/transcriptions response. */
export const TranscriptionResponseSchema = v.object({
  text: v.string(),
});
export type TranscriptionResponse = v.InferOutput<typeof TranscriptionResponseSchema>;
