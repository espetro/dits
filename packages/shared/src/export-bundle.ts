import * as v from "valibot";
import { ReportSchema } from "./report";
import { SessionSchema, TurnSchema } from "./session";

/**
 * POST /v1/sessions/export response. The bundle is agent-readable: stable
 * field order, a `version` for forward compatibility, and deliberately no
 * API keys, provider config, or document bytes.
 */
export const ExportBundleSessionSchema = v.object({
  session: SessionSchema,
  turns: v.array(TurnSchema),
  report: v.optional(ReportSchema),
});
export type ExportBundleSession = v.InferOutput<typeof ExportBundleSessionSchema>;

export const ExportBundleSchema = v.object({
  version: v.literal(1),
  /** ISO 8601 */
  exported_at: v.pipe(v.string(), v.isoTimestamp()),
  app_version: v.string(),
  sessions: v.array(ExportBundleSessionSchema),
});
export type ExportBundle = v.InferOutput<typeof ExportBundleSchema>;
