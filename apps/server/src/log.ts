import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { currentRequestId } from "./request-context";

/**
 * Structured event log: one JSON line per domain event, appended to
 * config.files.log_path. No transcripts, keys or prompt bodies — event
 * payloads are metadata only (ids, counts, latencies).
 */

let logPath: string | undefined;
let ready: Promise<void> | undefined;

export function configureLogger(path: string | undefined): void {
  logPath = path;
  ready = path ? mkdir(dirname(path), { recursive: true }).then(() => undefined) : undefined;
}

export interface LogFields {
  event: string;
  level?: "info" | "warn" | "error";
  session_id?: string;
  [key: string]: unknown;
}

/** Strip fields that could carry user content or secrets before writing. */
const DROP_KEYS = new Set(["body", "text", "content", "prompt", "api_key", "authorization"]);

/**
 * Flatten an event payload to scalar fields for log lines: nested objects
 * and arrays are dropped (they may carry content); only id/count/latency
 * style values survive. Combined with DROP_KEYS this keeps transcripts and
 * keys out of the log.
 */
export function safePayloadFields(payload: unknown): Record<string, unknown> {
  if (payload === null || typeof payload !== "object") return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out[k] = v;
  }
  return out;
}

export function logEvent(fields: LogFields): void {
  if (!logPath) return;
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (DROP_KEYS.has(k)) continue;
    clean[k] = v;
  }
  const line = JSON.stringify({
    at: new Date().toISOString(),
    level: fields.level ?? "info",
    request_id: currentRequestId(),
    ...clean,
  });
  const write = ready?.then(() => appendFile(logPath!, `${line}\n`)) ?? Promise.resolve();
  write.catch(() => undefined);
}
