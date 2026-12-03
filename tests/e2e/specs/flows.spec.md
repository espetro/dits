# flows

The user-flow catalog, executed end to end against the test-mode stack.
Scenario source of truth for `flows.spec.ts`; ids F1-F8 match
`.agents/docs/flows.md`. Everything here is headless-safe: no mic, no
virtual audio device, no multimodal model.

## F1 configure: persona, tone and duration are first-class

- POST /v1/sessions with persona, tone and duration_min returns 201 echoing all three

- GET /v1/sessions/:id round-trips persona and tone; started_at is absent before the interview begins

- PATCH status interviewing stamps started_at exactly once

- GET /v1/sessions?persona=<p> filters the history list to that persona

## F2 golden voice path (server half): injected audio runs the full pipeline

- POST /v1/audio/speech returns a wav the server itself produced

- POST /v1/test/inject-audio/:id feeds that wav through STT -> LLM -> TTS with no audio device

- the mock STT transcript and mock LLM reply persist as user and agent turns

- GET /v1/test/pipeline/:id shows stt, llm and tts stages with no stalled_at

## F3 text-only path: REST turns drive the agent loop

- POST /v1/test/seed is not needed; a fresh session accepts a typed user turn

- POST /v1/sessions/:id/turns speaker user fires the headless agent loop

- the scripted mock reply lands as an agent turn and the session flips to interviewing with started_at

## F4 interrupt: a mid-reply interrupt leaves the session usable

- a voice WS text turn starts an agent reply

- {t:"interrupt"} is accepted without erroring the connection

- a subsequent turn still produces an agent_transcript reply

## F5 report: generation is server-side and idempotent

- POST /v1/sessions/:id/report generates via the configured brain and returns 201

- the stored report matches ReportSchema fields and the session status becomes reported

- a second POST returns the same generated_at without regenerating

- the history summary row carries overall_score, has_report and score_delta

## F6 history: seed, filter, paginate, bulk delete, export

- POST /v1/test/seed creates reported sessions under one persona

- GET /v1/sessions?persona=&limit= pages through next_cursor without repeats

- POST /v1/sessions/delete removes the ids and reports missing ids idempotently

- POST /v1/sessions/export returns a versioned bundle with session, turns and report and no secrets

## F7 degraded states: health reflects pipeline failures

- GET /v1/health reports ok with db/llm/voice_models checks and a metrics snapshot

- with the mock provider failing (401), a user turn produces an llm.failed event

- GET /v1/health then reports checks.llm unreachable; clearing the failure restores ok

## F8 error copy: AppError details on the wire

- an unknown session returns {error, code, details} where details is a DI_* AppError

- details.context.ref equals the response x-request-id header

- details.checks is a non-empty ordered remediation list and retryable matches the status class
