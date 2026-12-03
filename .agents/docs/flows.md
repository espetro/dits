# user flows

The canonical flow catalog for di. Every flow is driveable headless — an
agent or QA run exercises the same code paths a human does, asserting on
data (API responses, `/v1/test/*` state, persisted turns) rather than DOM.
`tests/e2e/flows.spec.ts` executes these against the test-mode stack; the
F-ids are stable references for plans, tickets and handoffs.

Golden rule: no flow requires a microphone, a virtual audio device, or a
multimodal model. Audio is exercised through the `/v1/audio/*` contract and
`/v1/test/inject-audio` (server-side), and through Playwright's fake-media
flags only where the browser capture path itself is the subject.

## test surface quick reference

- `POST /v1/test/seed` `{count?, persona?, tone?, reported?, turns?}` — deterministic sessions with turns and reports for history/report flows.
- `POST /v1/test/reset` — wipe all interview data (same semantics as `DELETE /v1/data`).
- `GET /v1/test/state` — sessions + reports; `GET /v1/test/events?session_id=` — event log; `GET /v1/test/pipeline/:id` — ordered voice pipeline stages + `stalled_at`.
- `POST /v1/test/inject-audio/:sessionId` — wav body or `{audio_base64}`; feeds the server-side STT stage exactly like live capture (same events, same persisted turns, no mic).
- `POST /v1/sessions/:id/turns` with `speaker:"user"` — drives the full agent loop over pure HTTP (F3); the reply lands as an agent turn.
- `POST /v1/audio/speech` `{input}` -> wav; `POST /v1/audio/transcriptions` (multipart `file` or raw wav/L16) -> `{text}`. Always on, not testMode-gated: the agent's ears and mouth.
- Mock provider knobs (`packages/evals/mock-provider`): `POST /__fail {mode}` failure injection, `POST /__chat {delay_ms?, script?, echo?, clear?}` — the fake agent: deterministic replies, scriptable latency, prompt-echo mode.
- `GET /v1/health` — unauthenticated probe: db/llm/voice_models checks, recent `AppError` ring, metrics snapshot.

## F1 configure

Setup page picks persona, tone (`warm|direct|adversarial`) and duration;
`POST /v1/sessions` echoes them first-class. `started_at` stays absent until
the interview actually begins (WS connect, PATCH to `interviewing`, or first
REST/voice turn).

Assert: 201 echoes `persona`/`tone`/`duration_min`; `GET /v1/sessions/:id`
round-trips them; `GET /v1/sessions?persona=` filters.

## F2 golden voice path

Session -> utterance -> transcript -> agent reply -> spoken audio -> both
turns persisted with pipeline timing.

Server-side half (any agent): `POST /v1/audio/speech` to make a wav,
`POST /v1/test/inject-audio/:id` to run it through STT -> LLM -> TTS,
then assert `GET /v1/sessions/:id/turns` (user + agent) and
`GET /v1/test/pipeline/:id` (stt/llm/tts stages, no `stalled_at`).

Browser half (Playwright): launch Chromium with
`--use-fake-device-for-media-stream --use-fake-file-for-media-stream=<wav>`
where the wav comes from tier 1; the real getUserMedia -> VAD -> WS path
runs against known audio. Covered by the voice-harness/wasm specs; the golden
path must never require a real mic.

## F3 text-only path

Session -> typed turns -> agent replies, no audio at all. The primary
channel for non-multimodal agents: `POST /v1/sessions/:id/turns`
`speaker:"user"` fires the headless agent loop; poll `GET .../turns` for the
agent reply. The mock's `/__chat` `script`/`echo`/`delay_ms` knobs make
replies deterministic and latency scriptable.

Assert: agent turn persisted with expected text; session flips to
`interviewing` with `started_at`; `/v1/test/events` shows `turn.persisted`.

## F4 interrupt / cancel mid-reply

WS `{t:"interrupt"}` (or close) during agent speech aborts TTS and leaves
the session usable. Assert: an interrupt event lands, no orphaned turns,
and a subsequent turn still gets a reply.

## F5 report generation and viewing

Finished session -> `POST /v1/sessions/:id/report` -> `ReportSchema` body;
idempotent second POST returns the stored report; session status becomes
`reported`; `GET /v1/sessions` summary rows carry `overall_score`,
`has_report`, `score_delta`.

## F6 history

`POST /v1/test/seed` for data -> `GET /v1/sessions` paginated
(`limit`/`cursor`/`next_cursor`) with `persona`/`status` filters ->
`POST /v1/sessions/delete` bulk (idempotent, `missing` reported) ->
`POST /v1/sessions/export` versioned bundle (no keys, no provider config).
Undo is a frontend delayed delete; there is no soft delete.

## F7 offline and degraded states

`GET /v1/health` drives the offline page and reconnect pill: `checks.db`,
`checks.llm` (`unreachable` after a recent pipeline failure),
`checks.voice_models` (`missing`/`downloading` for builtin packs). Failure
injection via mock `/__fail` (`401`, `sse-error`, `slow-reasoning`) covers
LLM-down paths; missing voice models surface as `DI_VOICE_MODEL_MISSING`
with `di models pull` as the remediation check.

## F8 error copy

Every `AppError` code reachable: error bodies carry `{error, code, details}`
where `details` is the stable `AppError` (`DI_*` code, `context.ref` =
`x-request-id`, ordered `checks`, `retryable`). `buildAgentPrompt(details)`
in `@di/shared` produces the clipboard text; unit tests in
`packages/shared/src/errors.test.ts` pin the format. `GET /v1/health`
`errors[]` is the recent-failure ring for agents to poll.
