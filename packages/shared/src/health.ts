import * as v from "valibot";
import { AppErrorSchema } from "./errors";

export const HealthCheckStatusSchema = v.picklist([
  "ok",
  "unreachable",
  "unconfigured",
  "missing",
  "downloading",
  "down",
]);
export type HealthCheckStatus = v.InferOutput<typeof HealthCheckStatusSchema>;

/**
 * GET /v1/health: the cheap probe behind the offline page, mic-check chips
 * and the reconnect pill. Unauthenticated, no secrets, no upstream calls —
 * `metrics` is the in-process registry snapshot for agents.
 */
export const HealthResponseSchema = v.object({
  ok: v.literal(true),
  version: v.string(),
  uptime_s: v.pipe(v.number(), v.minValue(0)),
  checks: v.object({
    db: v.picklist(["ok", "down"]),
    llm: v.picklist(["ok", "unreachable", "unconfigured"]),
    voice_models: v.picklist(["ok", "missing", "downloading", "unconfigured"]),
  }),
  /** recent AppError-shaped failures (ring buffer, newest last). */
  errors: v.array(AppErrorSchema),
  metrics: v.record(v.string(), v.unknown()),
});
export type HealthResponse = v.InferOutput<typeof HealthResponseSchema>;
