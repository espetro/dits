import * as v from "valibot";
import { TurnSchema } from "./session";

/**
 * ACP bridge WebSocket contracts for GET /v1/sessions/:id/acp.
 *
 * The bridge is the thin-server half of the overhaul architecture: the
 * browser owns all audio (capture, VAD, STT, TTS) and sends finished user
 * utterances as text; the server forwards them to a held ACP agent
 * subprocess (Claude Code, Codex, Gemini CLI) and streams the agent's
 * reply chunks back. The server never processes audio.
 *
 * One WS connection maps to one ACP session on one agent subprocess. The
 * agent's conversation state lives in the ACP session, so reconnects
 * re-attach by session id (the bridge keeps the subprocess alive across
 * socket drops until the session is closed or the server stops).
 */

/** Client -> server: one finished user utterance (STT output or typed text). */
export const AcpUserTurnMessageSchema = v.object({
  t: v.literal("user_turn"),
  text: v.pipe(v.string(), v.minLength(1)),
});
export type AcpUserTurnMessage = v.InferOutput<typeof AcpUserTurnMessageSchema>;

/** Client -> server: cancel the in-flight agent turn (barge-in). */
export const AcpCancelMessageSchema = v.object({
  t: v.literal("cancel"),
});
export type AcpCancelMessage = v.InferOutput<typeof AcpCancelMessageSchema>;

/** Client -> server WS messages. */
export const AcpClientMessageSchema = v.union([AcpUserTurnMessageSchema, AcpCancelMessageSchema]);
export type AcpClientMessage = v.InferOutput<typeof AcpClientMessageSchema>;

/** Server -> client: bridge + agent lifecycle. */
export const AcpStatusMessageSchema = v.object({
  t: v.literal("status"),
  /** spawning = subprocess starting; ready = session/new done; busy = a turn is in flight */
  state: v.picklist(["spawning", "ready", "busy", "closed", "error"]),
  /** agent-reported name/version once initialize completed */
  agent: v.optional(v.string()),
  message: v.optional(v.string()),
});
export type AcpStatusMessage = v.InferOutput<typeof AcpStatusMessageSchema>;

/** Server -> client: one streamed agent reply chunk (session/update agent_message_chunk). */
export const AcpAgentChunkMessageSchema = v.object({
  t: v.literal("agent_chunk"),
  text: v.string(),
});
export type AcpAgentChunkMessage = v.InferOutput<typeof AcpAgentChunkMessageSchema>;

/** Server -> client: persisted user turn (echo of what was forwarded to the agent). */
export const AcpUserTranscriptMessageSchema = v.object({
  t: v.literal("user_transcript"),
  turn: TurnSchema,
});
export type AcpUserTranscriptMessage = v.InferOutput<typeof AcpUserTranscriptMessageSchema>;

/** Server -> client: persisted agent turn (full reply, after the last chunk). */
export const AcpAgentTranscriptMessageSchema = v.object({
  t: v.literal("agent_transcript"),
  turn: TurnSchema,
  /** ACP stopReason of the completed prompt turn ("end_turn", "cancelled", ...) */
  stop_reason: v.optional(v.string()),
});
export type AcpAgentTranscriptMessage = v.InferOutput<typeof AcpAgentTranscriptMessageSchema>;

/** Server -> client: bridge-level error (agent died, prompt failed, bad message). */
export const AcpErrorMessageSchema = v.object({
  t: v.literal("error"),
  message: v.string(),
});
export type AcpErrorMessage = v.InferOutput<typeof AcpErrorMessageSchema>;

/** Server -> client WS messages. */
export const AcpServerMessageSchema = v.union([
  AcpStatusMessageSchema,
  AcpAgentChunkMessageSchema,
  AcpUserTranscriptMessageSchema,
  AcpAgentTranscriptMessageSchema,
  AcpErrorMessageSchema,
]);
export type AcpServerMessage = v.InferOutput<typeof AcpServerMessageSchema>;
