/**
 * In-process metrics registry: counters and latency histograms for the
 * health endpoint and agents. No infra, no labels cardinality beyond a few
 * bounded keys (route, status, pipeline stage).
 */

interface HistogramState {
  count: number;
  sum: number;
  min: number;
  max: number;
  /** ring of recent samples for percentiles; bounded so memory stays flat. */
  samples: number[];
}

const SAMPLE_CAP = 512;

function metricKey(name: string, labels?: Record<string, string>): string {
  if (!labels) return name;
  const inner = Object.keys(labels)
    .sort()
    .map((k) => `${k}=${labels[k]}`)
    .join(",");
  return `${name}{${inner}}`;
}

class MetricsRegistry {
  private readonly counters = new Map<string, number>();
  private readonly histograms = new Map<string, HistogramState>();

  clear(): void {
    this.counters.clear();
    this.histograms.clear();
  }

  increment(name: string, labels?: Record<string, string>, by = 1): void {
    const key = metricKey(name, labels);
    this.counters.set(key, (this.counters.get(key) ?? 0) + by);
  }

  observe(name: string, valueMs: number, labels?: Record<string, string>): void {
    if (!Number.isFinite(valueMs)) return;
    const key = metricKey(name, labels);
    let h = this.histograms.get(key);
    if (!h) {
      h = { count: 0, sum: 0, min: Infinity, max: -Infinity, samples: [] };
      this.histograms.set(key, h);
    }
    h.count += 1;
    h.sum += valueMs;
    if (valueMs < h.min) h.min = valueMs;
    if (valueMs > h.max) h.max = valueMs;
    h.samples.push(valueMs);
    if (h.samples.length > SAMPLE_CAP) h.samples.splice(0, h.samples.length - SAMPLE_CAP);
  }

  /** JSON snapshot for GET /v1/health. */
  snapshot(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of this.counters) out[`c.${k}`] = v;
    for (const [k, h] of this.histograms) {
      const sorted = [...h.samples].sort((a, b) => a - b);
      const pct = (p: number) =>
        sorted.length === 0
          ? undefined
          : sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
      out[`h.${k}`] = {
        count: h.count,
        avg_ms: h.count ? Math.round(h.sum / h.count) : 0,
        min_ms: h.count ? Math.round(h.min) : 0,
        max_ms: h.count ? Math.round(h.max) : 0,
        p50_ms: pct(0.5),
        p95_ms: pct(0.95),
      };
    }
    return out;
  }
}

export const metrics = new MetricsRegistry();

/** Pipeline event types that carry latency_ms in their payload. */
const LATENCY_EVENTS: Record<string, string> = {
  "llm.result": "llm",
  "llm.failed": "llm",
  "stt.result": "stt",
  "stt.failed": "stt",
  "tts.result": "tts",
  "tts.failed": "tts",
};

const FAILURE_EVENTS = new Set(["llm.failed", "stt.failed", "tts.failed"]);

let lastLlmFailureAt = 0;

/** ms since the last llm pipeline failure; Infinity when none recorded. */
export function msSinceLlmFailure(): number {
  return lastLlmFailureAt === 0 ? Infinity : Date.now() - lastLlmFailureAt;
}

/** Test hook. */
export function resetLlmFailureClock(): void {
  lastLlmFailureAt = 0;
}

/** Feed one domain event into the registry; called from the event sink. */
export function recordEventMetrics(type: string, payload: unknown): void {
  const stage = LATENCY_EVENTS[type];
  if (stage) {
    metrics.increment(`pipeline.${stage}.requests`);
    if (FAILURE_EVENTS.has(type)) {
      metrics.increment(`pipeline.${stage}.failures`);
      if (type === "llm.failed") lastLlmFailureAt = Date.now();
    }
    const latency = (payload as { latency_ms?: unknown } | undefined)?.latency_ms;
    if (typeof latency === "number") metrics.observe(`pipeline.${stage}.latency_ms`, latency);
  }
  if (type === "turn.metrics") {
    const m = payload as {
      vad_ms?: number;
      stt_ms?: number;
      llm_ttft_ms?: number;
      first_audio_ms?: number;
      total_ms?: number;
    };
    for (const [field, name] of [
      ["vad_ms", "voice.turn.vad_ms"],
      ["stt_ms", "voice.turn.stt_ms"],
      ["llm_ttft_ms", "voice.turn.llm_ttft_ms"],
      ["first_audio_ms", "voice.turn.first_audio_ms"],
      ["total_ms", "voice.turn.total_ms"],
    ] as const) {
      const v = m[field];
      if (typeof v === "number") metrics.observe(name, v);
    }
  }
}

/** Test hook: wipe all series. */
export function resetMetrics(): void {
  metrics.clear();
}
