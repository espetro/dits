import { persistentAtom } from "@nanostores/persistent";
import { computed } from "nanostores";
import { envNum } from "./env";
import { PROVIDER_PROFILE_STORAGE_KEY, decodeProviderProfile } from "@di/shared";
import type { ProviderSections } from "@di/shared";
import { $voiceSttEngine, $voiceTtsEngine } from "../stores/voice";
import { DEMO_LLM, DEMO_LLM_ENABLED } from "./demo-llm";
import { isPublicSite } from "./public-site";

/**
 * Deployment reachability: whether the di server hosts this app. The voice
 * driver is server-side only when BOTH stt and tts picks ask for it
 * ("server" pick, or "" auto) AND the health probe answers — otherwise the
 * browser driver runs the resolved per-layer engines.
 */

/** Zero-conf llm preselected on the public static build when the deployment carries one. */
export function defaultProviderProfile(): ProviderSections | null {
  if (!isPublicSite() || !DEMO_LLM_ENABLED) return null;
  return {
    llm: {
      mode: "remote",
      baseUrl: DEMO_LLM.baseUrl,
      apiKey: DEMO_LLM.apiKey,
      model: DEMO_LLM.model,
      flavor: "openai",
    },
  };
}

/** null = no BYO provider configured. */
export const $providerProfile = persistentAtom<ProviderSections | null>(
  PROVIDER_PROFILE_STORAGE_KEY,
  defaultProviderProfile(),
  {
    encode: (value) => JSON.stringify(value),
    decode: (raw) => decodeProviderProfile(raw),
  },
);

/** Show first 3 + last 2 chars of a secret key; short keys collapse to dots. */
export function redactKey(key: string): string {
  if (key.length <= 5) return "•".repeat(key.length);
  return `${key.slice(0, 3)}${"•".repeat(Math.min(key.length - 5, 8))}${key.slice(-2)}`;
}

export const $serverReachable = persistentAtom<boolean | null>("di.server-reachable", null, {
  encode: String,
  decode: (raw) => (raw === "true" ? true : raw === "false" ? false : null),
});

/** Whether the di server has an ACP agent configured (the ACP brain path). */
export const $serverAcp = persistentAtom<boolean | null>("di.server-acp", null, {
  encode: String,
  decode: (raw) => (raw === "true" ? true : raw === "false" ? false : null),
});

/**
 * Which brain drives the session: "provider" (the built-in llm pipeline) or
 * "acp" (the server's ACP agent subprocess). "acp" needs a server with an
 * agent configured; without one the session falls back to the provider path.
 */
export type BrainKind = "provider" | "acp";

export const $brainKind = persistentAtom<BrainKind>("di.brain", "provider", {
  encode: String,
  decode: (raw) => (raw === "acp" ? "acp" : "provider"),
});

export const API_BASE = (import.meta.env.VITE_DI_API_BASE as string | undefined) ?? "";

/** Health-probe budget: keep it short — it only gates driver selection. */
const PROBE_TIMEOUT_MS = envNum("VITE_SERVER_PROBE_TIMEOUT_MS", 2_000);

/**
 * Strict health check: the di server answers JSON `{ok:true}` — anything else
 * (including a 200 from an SPA fallback serving index.html) is not a server.
 * Same check `probeServer` and voice driver selection use.
 */
export async function isHealthResponse(res: Response): Promise<boolean> {
  if (!res.ok) return false;
  const type = res.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) return false;
  try {
    const body: unknown = await res.json();
    return typeof body === "object" && body !== null && (body as { ok?: unknown }).ok === true;
  } catch {
    return false;
  }
}

/** Health body check on an already-parsed payload (the response body is read once). */
function isHealthBody(res: Response, body: unknown): boolean {
  if (!res.ok) return false;
  const type = res.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) return false;
  return typeof body === "object" && body !== null && (body as { ok?: unknown }).ok === true;
}

let inflightProbe: Promise<boolean> | null = null;

/**
 * Resolves once the health probe in flight (if any) has settled. Provider
 * calls await this before choosing relay vs browser-direct, so a call made
 * while the probe is pending (stale cache, slow server) is not sent
 * browser-direct to a CORS-walled endpoint. Bounded by the probe timeout.
 */
export async function settleServerProbe(): Promise<void> {
  await inflightProbe;
}

export function probeServer(): Promise<boolean> {
  inflightProbe ??= runProbe().finally(() => {
    inflightProbe = null;
  });
  return inflightProbe;
}

async function runProbe(): Promise<boolean> {
  const pinned = import.meta.env.VITE_VOICE_DEFAULT;
  // The public static deployment is client-only by construction: probing
  // would itself be a di server API call against the static origin.
  if (isPublicSite() || pinned === "browser") {
    $serverReachable.set(false);
    return false;
  }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
    const res = await fetch(`${API_BASE}/api/health`, {
      method: "GET",
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    const body = (await res.json().catch(() => null)) as { ok?: unknown; acp?: unknown } | null;
    const ok = isHealthBody(res, body);
    $serverReachable.set(ok);
    $serverAcp.set(ok && body?.acp === true);
    return ok;
  } catch {
    $serverReachable.set(false);
    $serverAcp.set(false);
    return false;
  }
}

/**
 * A layer pick wants the server when it is "server" explicitly, or "" auto
 * (auto preserves the di-hosted default of the old server runtime).
 */
export function pickWantsServer(pick: string): boolean {
  return pick === "server" || pick === "";
}

/**
 * True when voice runs on the di server: both speech layers ask for it and
 * the probe hasn't disproven reachability (null = not probed yet — the
 * server-side read is the optimistic default, matching the old behavior
 * where "server" was assumed until the probe said otherwise).
 */
export const $serverDriven = computed(
  [$voiceSttEngine, $voiceTtsEngine, $serverReachable],
  (stt, tts, reachable): boolean =>
    !isPublicSite() && pickWantsServer(stt) && pickWantsServer(tts) && reachable !== false,
);

/** Kick off the probe once per app; safe to call repeatedly. */
let probeStarted = false;
export function ensureRuntimeProbe(): void {
  if (probeStarted) return;
  probeStarted = true;
  // always re-verify: a persisted `true` can be stale (server stopped since)
  void probeServer();
}
