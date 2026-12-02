import * as v from "valibot";
import { DEFAULT_SESSION_TOOLS, SessionSchema, ToolStateSchema, TurnSchema } from "@di/shared";
import type { Session, Turn } from "@di/shared";

/** sessions.tools is stored as JSON text; absent pre-p3 rows mean the default toolset. */
export function parseSessionTools(raw: string | null | undefined): Record<string, string> {
  if (!raw) return { ...DEFAULT_SESSION_TOOLS };
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = v.safeParse(ToolStateSchema, parsed);
    const tools = result.success ? result.output : {};
    return Object.keys(tools).length > 0 ? tools : { ...DEFAULT_SESSION_TOOLS };
  } catch {
    return { ...DEFAULT_SESSION_TOOLS };
  }
}

export interface SessionRow {
  id: string;
  title: string;
  mode: string;
  created_at: string;
  status: string;
  duration_min: number;
  plan: string | null;
  prompt: string | null;
  tools: string | null;
  persona: string | null;
  tone: string | null;
  started_at: string | null;
}

/** Row -> SessionSchema output; null columns become absent optionals. */
export function toSession(row: SessionRow): Session {
  return v.parse(SessionSchema, {
    ...row,
    plan: row.plan ?? undefined,
    prompt: row.prompt ?? undefined,
    tools: parseSessionTools(row.tools),
    persona: row.persona ?? undefined,
    tone: row.tone ?? undefined,
    started_at: row.started_at ?? undefined,
  });
}

export function toTurn(row: {
  id: string;
  session_id: string;
  seq: number;
  speaker: "user" | "agent";
  text: string;
  created_at: string;
  source: "voice" | "text";
  started_ms: number | null;
  ended_ms: number | null;
}): Turn {
  return v.parse(TurnSchema, {
    ...row,
    started_ms: row.started_ms ?? undefined,
    ended_ms: row.ended_ms ?? undefined,
  });
}

/** Opaque keyset cursor: base64url JSON {created_at, id} of the last row. */
export function encodeCursor(row: { created_at: string; id: string }): string {
  return Buffer.from(JSON.stringify({ c: row.created_at, i: row.id }), "utf8").toString(
    "base64url",
  );
}

export function decodeCursor(raw: string): { created_at: string; id: string } | undefined {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as {
      c?: unknown;
      i?: unknown;
    };
    if (typeof parsed.c === "string" && typeof parsed.i === "string") {
      return { created_at: parsed.c, id: parsed.i };
    }
  } catch {
    // fall through
  }
  return undefined;
}

export const SESSION_TERMINAL = new Set(["finished", "reported", "discarded"]);
