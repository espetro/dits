import * as v from "valibot";

/**
 * Stable `DI_*` error codes. These are the contract the error pages and the
 * "copy for your agent" flow speak; the legacy lowercase `code` field on API
 * error bodies maps onto them via DI_CODE_BY_LEGACY_CODE.
 */
export const AppErrorCodeSchema = v.picklist([
  "DI_SERVER_UNREACHABLE",
  "DI_PORT_IN_USE",
  "DI_LLM_UNREACHABLE",
  "DI_LLM_UNCONFIGURED",
  "DI_EMBEDDINGS_UNCONFIGURED",
  "DI_VOICE_MODEL_MISSING",
  "DI_STT_FAILED",
  "DI_TTS_FAILED",
  "DI_REPORT_FAILED",
  "DI_REPORT_UNCONFIGURED",
  "DI_UPSTREAM",
  "DI_NOT_FOUND",
  "DI_BAD_REQUEST",
  "DI_UNAUTHORIZED",
  "DI_FORBIDDEN",
  "DI_UPGRADE_REQUIRED",
  "DI_VALIDATION",
  "DI_CAP_EXCEEDED",
  "DI_UNSUPPORTED_TYPE",
  "DI_INTERNAL",
]);
export type AppErrorCode = v.InferOutput<typeof AppErrorCodeSchema>;

/** One ordered remediation step an agent or human can run verbatim. */
export const AgentCheckSchema = v.object({
  step: v.string(),
  command: v.optional(v.string()),
});
export type AgentCheck = v.InferOutput<typeof AgentCheckSchema>;

export const AppErrorContextSchema = v.object({
  app_version: v.string(),
  os: v.string(),
  /** ISO 8601 */
  at: v.pipe(v.string(), v.isoTimestamp()),
  /** x-request-id of the failing request; greppable in the server log. */
  ref: v.optional(v.string()),
  session_id: v.optional(v.pipe(v.string(), v.uuid())),
});
export type AppErrorContext = v.InferOutput<typeof AppErrorContextSchema>;

/**
 * The error payload the UI renders and `buildAgentPrompt` serializes for the
 * clipboard. `message` is one sentence cause; `checks` are ordered, real
 * commands; `ref` ties back to the request's log lines.
 */
export const AppErrorSchema = v.object({
  code: AppErrorCodeSchema,
  message: v.string(),
  status: v.pipe(v.number(), v.integer(), v.minValue(100), v.maxValue(599)),
  context: AppErrorContextSchema,
  checks: v.array(AgentCheckSchema),
  retryable: v.boolean(),
});
export type AppError = v.InferOutput<typeof AppErrorSchema>;

/**
 * Legacy lowercase `code` values still emitted on the wire -> their `DI_*`
 * contract code. Keep in sync with apps/server error sites; unmapped codes
 * fall back to DI_INTERNAL via diCodeForLegacy.
 */
export const DI_CODE_BY_LEGACY_CODE: Record<string, AppErrorCode> = {
  not_found: "DI_NOT_FOUND",
  session_not_found: "DI_NOT_FOUND",
  document_not_found: "DI_NOT_FOUND",
  provider_settings_not_found: "DI_NOT_FOUND",
  settings_section_unknown: "DI_NOT_FOUND",
  session_id_mismatch: "DI_BAD_REQUEST",
  relay_bad_url: "DI_BAD_REQUEST",
  settings_invalid: "DI_BAD_REQUEST",
  settings_body_invalid: "DI_BAD_REQUEST",
  no_files: "DI_BAD_REQUEST",
  tts_test_bad_text: "DI_BAD_REQUEST",
  stt_bad_audio: "DI_BAD_REQUEST",
  upgrade_required: "DI_UPGRADE_REQUIRED",
  unauthorized: "DI_UNAUTHORIZED",
  forbidden_host: "DI_FORBIDDEN",
  forbidden_origin: "DI_FORBIDDEN",
  report_unconfigured: "DI_REPORT_UNCONFIGURED",
  llm_unconfigured: "DI_LLM_UNCONFIGURED",
  no_embeddings: "DI_EMBEDDINGS_UNCONFIGURED",
  report_failed: "DI_REPORT_FAILED",
  llm_test_failed: "DI_LLM_UNREACHABLE",
  stt_model_missing: "DI_VOICE_MODEL_MISSING",
  tts_test_off: "DI_TTS_FAILED",
  stt_test_off: "DI_STT_FAILED",
  tts_empty: "DI_TTS_FAILED",
  tts_failed: "DI_TTS_FAILED",
  stt_failed: "DI_STT_FAILED",
  relay_upstream: "DI_UPSTREAM",
  cap: "DI_CAP_EXCEEDED",
  too_large: "DI_CAP_EXCEEDED",
  unsupported_type: "DI_UNSUPPORTED_TYPE",
};

export function diCodeForLegacy(legacyCode: string): AppErrorCode {
  return DI_CODE_BY_LEGACY_CODE[legacyCode] ?? "DI_INTERNAL";
}

const CHECKS_LLM: AgentCheck[] = [
  { step: "validate the config file", command: "di --check" },
  {
    step: "show the effective llm endpoint and model",
    command: "rg -n 'base_url|model' config.yaml",
  },
  {
    step: "probe the provider's models endpoint directly",
    command:
      'curl -sS "$DI_LLM__BASE_URL/models" -H "authorization: Bearer $DI_LLM__API_KEY" | head',
  },
];

const CHECKS_VOICE_MODELS: AgentCheck[] = [
  { step: "list the builtin voice model cache", command: "di models list" },
  { step: "download missing builtin models", command: "di models pull" },
];

const CHECKS_SERVER: AgentCheck[] = [
  { step: "probe the running server", command: "curl -sS http://localhost:3000/v1/health" },
  { step: "validate config and provider reachability", command: "di --check" },
];

const CHECKS_DEFAULT: AgentCheck[] = [
  { step: "validate config and provider reachability", command: "di --check" },
  { step: "inspect the server log for the request ref", command: "tail -n 200 .di/logs/di.log" },
];

/** Ordered, real remediation steps per code family. */
export function checksForCode(code: AppErrorCode): AgentCheck[] {
  switch (code) {
    case "DI_LLM_UNREACHABLE":
    case "DI_LLM_UNCONFIGURED":
      return CHECKS_LLM;
    case "DI_VOICE_MODEL_MISSING":
      return CHECKS_VOICE_MODELS;
    case "DI_SERVER_UNREACHABLE":
    case "DI_PORT_IN_USE":
      return CHECKS_SERVER;
    case "DI_UPSTREAM":
      return [
        {
          step: "confirm the upstream provider is reachable",
          command: "curl -sS -o /dev/null -w '%{http_code}' \"$DI_LLM__BASE_URL/models\"",
        },
        {
          step: "check for a stale process holding the port",
          command: "lsof -nP -iTCP -sTCP:LISTEN | rg di",
        },
      ];
    default:
      return CHECKS_DEFAULT;
  }
}

export interface BuildAgentPromptOptions {
  /** Override the checks (e.g. DI_PORT_IN_USE names the real port). */
  checks?: AgentCheck[];
}

/**
 * Style C agent handoff: stable code line, one-sentence cause, context,
 * ordered checks with real commands, guardrail. Never transcripts or keys —
 * the schema carries none. Pure: runs in Bun and the browser.
 */
export function buildAgentPrompt(error: AppError, opts: BuildAgentPromptOptions = {}): string {
  const lines: string[] = [
    `di error: ${error.code}`,
    error.message,
    "",
    `context: di ${error.context.app_version} on ${error.context.os} at ${error.context.at}` +
      (error.context.ref ? ` · ref ${error.context.ref}` : "") +
      (error.context.session_id ? ` · session ${error.context.session_id}` : ""),
    "",
    "what to check, in order:",
  ];
  const checks = opts.checks ?? error.checks;
  checks.forEach((check, i) => {
    lines.push(
      check.command ? `${i + 1}. ${check.step} — \`${check.command}\`` : `${i + 1}. ${check.step}`,
    );
  });
  lines.push(
    "",
    "Ask me before killing any process or deleting data. Do not paste transcripts or API keys.",
  );
  return lines.join("\n");
}
