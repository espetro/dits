import { describe, expect, it } from "vitest";
import * as v from "valibot";
import {
  AppErrorSchema,
  DI_CODE_BY_LEGACY_CODE,
  buildAgentPrompt,
  checksForCode,
  diCodeForLegacy,
} from "./errors";
import type { AppError } from "./errors";

const baseError: AppError = {
  code: "DI_LLM_UNREACHABLE",
  message: "the configured llm endpoint did not answer",
  status: 502,
  context: {
    app_version: "0.1.0",
    os: "darwin",
    at: "2026-12-01T12:00:00.000Z",
    ref: "req-123",
    session_id: "123e4567-e89b-42d3-a456-426614174000",
  },
  checks: checksForCode("DI_LLM_UNREACHABLE"),
  retryable: true,
};

describe("AppErrorSchema", () => {
  it("accepts a well-formed error", () => {
    expect(v.safeParse(AppErrorSchema, baseError).success).toBe(true);
  });

  it("rejects an unknown DI code", () => {
    const r = v.safeParse(AppErrorSchema, { ...baseError, code: "DI_NOPE" });
    expect(r.success).toBe(false);
  });
});

describe("diCodeForLegacy", () => {
  it("maps every documented legacy code to a DI code", () => {
    for (const [legacy, di] of Object.entries(DI_CODE_BY_LEGACY_CODE)) {
      expect(diCodeForLegacy(legacy), legacy).toBe(di);
    }
  });

  it("falls back to DI_INTERNAL for unknown codes", () => {
    expect(diCodeForLegacy("something_new")).toBe("DI_INTERNAL");
  });
});

describe("buildAgentPrompt", () => {
  it("produces the stable style-C handoff", () => {
    expect(buildAgentPrompt(baseError)).toMatchInlineSnapshot(`
      "di error: DI_LLM_UNREACHABLE
      the configured llm endpoint did not answer

      context: di 0.1.0 on darwin at 2026-12-01T12:00:00.000Z · ref req-123 · session 123e4567-e89b-42d3-a456-426614174000

      what to check, in order:
      1. validate the config file — \`di --check\`
      2. show the effective llm endpoint and model — \`rg -n 'base_url|model' config.yaml\`
      3. probe the provider's models endpoint directly — \`curl -sS "$DI_LLM__BASE_URL/models" -H "authorization: Bearer $DI_LLM__API_KEY" | head\`

      Ask me before killing any process or deleting data. Do not paste transcripts or API keys."
    `);
  });

  it("omits optional context fields when absent", () => {
    const minimal: AppError = {
      ...baseError,
      context: { app_version: "0.1.0", os: "linux", at: "2026-12-01T12:00:00.000Z" },
      checks: [{ step: "just look" }],
    };
    const out = buildAgentPrompt(minimal);
    expect(out).not.toContain("ref");
    expect(out).not.toContain("session");
    expect(out).toContain("1. just look");
  });

  it("never emits transcripts or keys (schema has no such fields)", () => {
    const out = buildAgentPrompt(baseError);
    expect(out).not.toContain("api_key");
    expect(out).not.toContain("sk-");
  });
});
