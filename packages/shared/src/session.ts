import * as v from "valibot";

export const SessionIdSchema = v.pipe(v.string(), v.uuid());
export type SessionId = v.InferOutput<typeof SessionIdSchema>;

export const SessionStatusSchema = v.picklist([
  "created",
  "interviewing",
  "finished",
  "reported",
  "discarded",
]);
export type SessionStatus = v.InferOutput<typeof SessionStatusSchema>;

export const InterviewModeSchema = v.picklist(["interview", "coach"]);
export type InterviewMode = v.InferOutput<typeof InterviewModeSchema>;

/** Interview persona tone picked on the setup page. */
export const InterviewToneSchema = v.picklist(["warm", "direct", "adversarial"]);
export type InterviewTone = v.InferOutput<typeof InterviewToneSchema>;

export const TurnSpeakerSchema = v.picklist(["user", "agent"]);
export type TurnSpeaker = v.InferOutput<typeof TurnSpeakerSchema>;

/** One transcript turn. Text input and voice input both produce Turns. */
export const TurnSchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  session_id: SessionIdSchema,
  seq: v.pipe(v.number(), v.integer(), v.minValue(0)),
  speaker: TurnSpeakerSchema,
  text: v.string(),
  /** ISO 8601 */
  created_at: v.pipe(v.string(), v.isoTimestamp()),
  source: v.picklist(["voice", "text"]),
  /**
   * Offset from session start (ms) when the turn's speech span began/ended.
   * Powers the report moments minimap and the per-turn pipeline debug view;
   * absent on turns persisted without timing (older rows, pure REST posts).
   */
  started_ms: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
  ended_ms: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
});
export type Turn = v.InferOutput<typeof TurnSchema>;

/**
 * Ordered map of dock tool id -> per-tool variant string (e.g. the editor's
 * language). The scenario card seeds this; `Record` insertion order is the
 * tab order. p3 ToolDock contract.
 */
export const SessionToolsSchema = v.record(v.string(), v.string());
export type SessionTools = v.InferOutput<typeof SessionToolsSchema>;

/** Toolset for sessions created before presets could pick one. */
export const DEFAULT_SESSION_TOOLS: SessionTools = { editor: "", whiteboard: "", code: "" };

export const SessionSchema = v.object({
  id: SessionIdSchema,
  title: v.pipe(v.string(), v.minLength(1)),
  mode: InterviewModeSchema,
  /** ISO 8601 */
  created_at: v.pipe(v.string(), v.isoTimestamp()),
  status: SessionStatusSchema,
  /** planned duration in minutes */
  duration_min: v.pipe(v.number(), v.integer(), v.minValue(5), v.maxValue(120)),
  plan: v.optional(v.string()),
  /** Candidate-provided brief (scenario card / custom prompt textarea). */
  prompt: v.optional(v.string()),
  tools: v.optional(SessionToolsSchema),
  /** Persona label the history list groups by (setup page pick). */
  persona: v.optional(v.string()),
  tone: v.optional(InterviewToneSchema),
  /** ISO 8601, set on the transition to `interviewing`. */
  started_at: v.optional(v.pipe(v.string(), v.isoTimestamp())),
});
export type Session = v.InferOutput<typeof SessionSchema>;

export const CreateSessionRequestSchema = v.object({
  title: v.pipe(v.string(), v.minLength(1)),
  mode: InterviewModeSchema,
  duration_min: v.pipe(v.number(), v.integer(), v.minValue(5), v.maxValue(120)),
  prompt: v.optional(v.string()),
  tools: v.optional(SessionToolsSchema),
  persona: v.optional(v.pipe(v.string(), v.minLength(1))),
  tone: v.optional(InterviewToneSchema),
});
export type CreateSessionRequest = v.InferOutput<typeof CreateSessionRequestSchema>;

export const UpdateSessionRequestSchema = v.object({
  status: SessionStatusSchema,
});
export type UpdateSessionRequest = v.InferOutput<typeof UpdateSessionRequestSchema>;

/**
 * Browser-pushed per-tool content state the agent reads via
 * GET /v1/sessions/:id/tools. Keyed by tool id so the set of tools is not
 * fixed at the contract layer (p3 ToolSpec registry).
 */
export const ToolStateSchema = v.record(v.string(), v.string());
export type ToolState = v.InferOutput<typeof ToolStateSchema>;

/** Worker -> server session event, appended to the event log surfaced at /v1/test/events. */
export const SessionEventSchema = v.object({
  session_id: SessionIdSchema,
  type: v.string(),
  payload: v.optional(v.unknown()),
  /** ISO 8601 */
  at: v.pipe(v.string(), v.isoTimestamp()),
});
export type SessionEvent = v.InferOutput<typeof SessionEventSchema>;

/** DELETE /v1/data: wipes all server-side interview data (sessions, turns, reports, documents). */
export const DataResetResponseSchema = v.object({
  ok: v.literal(true),
  /** number of sessions removed */
  sessions: v.pipe(v.number(), v.integer(), v.minValue(0)),
});
export type DataResetResponse = v.InferOutput<typeof DataResetResponseSchema>;

/**
 * History list row: the session plus the fields the design's row renders.
 * Server-computed fields a local SessionStore adapter may return undefined.
 */
export const SessionSummarySchema = v.object({
  ...SessionSchema.entries,
  /** seconds between started_at and the last recorded activity; undefined pre-start. */
  duration_actual_s: v.optional(v.pipe(v.number(), v.minValue(0))),
  /** report overall_score (0..10) when the session has a report. */
  overall_score: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(10))),
  /** overall_score minus the previous same-persona session's score. */
  score_delta: v.optional(v.number()),
  has_report: v.boolean(),
});
export type SessionSummary = v.InferOutput<typeof SessionSummarySchema>;

/** Parsed GET /v1/sessions query (server coerces the raw string params first). */
export const SessionListQuerySchema = v.object({
  persona: v.optional(v.string()),
  status: v.optional(SessionStatusSchema),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(200))),
  /** opaque keyset cursor from a previous response's next_cursor */
  cursor: v.optional(v.string()),
});
export type SessionListQuery = v.InferOutput<typeof SessionListQuerySchema>;

export const SessionListResponseSchema = v.object({
  items: v.array(SessionSummarySchema),
  next_cursor: v.optional(v.string()),
});
export type SessionListResponse = v.InferOutput<typeof SessionListResponseSchema>;

/** POST /v1/sessions/delete: bulk delete, idempotent over missing ids. */
export const BulkDeleteSessionsRequestSchema = v.object({
  ids: v.pipe(v.array(SessionIdSchema), v.minLength(1), v.maxLength(500)),
});
export type BulkDeleteSessionsRequest = v.InferOutput<typeof BulkDeleteSessionsRequestSchema>;

export const BulkDeleteSessionsResponseSchema = v.object({
  deleted: v.pipe(v.number(), v.integer(), v.minValue(0)),
  missing: v.array(SessionIdSchema),
});
export type BulkDeleteSessionsResponse = v.InferOutput<typeof BulkDeleteSessionsResponseSchema>;

/** POST /v1/sessions/export: omitted ids exports every session. */
export const ExportSessionsRequestSchema = v.object({
  ids: v.optional(v.pipe(v.array(SessionIdSchema), v.maxLength(500))),
});
export type ExportSessionsRequest = v.InferOutput<typeof ExportSessionsRequestSchema>;
