# apps/server/AGENTS.md

Hono API on Bun, storage in bun:sqlite via Kysely. `src/cli.ts` is the entry
(`--config`, `--check`). `src/api/routes.ts` defines `/v1/*`;
`src/api/test-mode.ts` mounts `/v1/test/*` when `DI_TEST_MODE=1`. Serves the
built SPA from `apps/web/dist/client` if present (bare API on `server.port` if
that directory is missing). Generates `/v1/openapi.json` in `src/api/app.ts`.

## ACP bridge (`src/acp/`)

The overhaul architecture's brain seam. `process.ts` wraps one ACP agent
subprocess (newline-delimited JSON-RPC over stdio: `initialize`,
`session/new`, `session/prompt`, `session/cancel`); `bridge.ts` holds one
agent per di session so a socket reconnect re-attaches to the same ACP
session and the conversation state survives; `ws.ts` serves
`GET /v1/sessions/:id/acp`.

The browser owns all audio: it sends finished user utterances as
`{t:"user_turn", text}` and receives the agent's reply as streamed
`agent_chunk` messages plus the persisted turns. The server never touches
audio on this path. `config.acp` (command/args/cwd/env) selects the agent;
without it the route 503s before the upgrade. A session created with a
scenario `prompt` gets one kickoff turn (no user turn row) so the agent
opens the conversation.

## Voice pipeline (`src/voice/`)

In-process: WS handler (`ws.ts`), per-connection `VoiceLoop` (`loop.ts`), and
adapter implementations — remote `stt/whisper-stt.ts`/`tts/pocket-tts.ts`
speaking OpenAI-compatible HTTP, or builtin `voice/builtin/` engines
(sherpa-onnx STT wasm + KittenTTS native onnxruntime in Bun workers over kkrpc). `VoiceLoop`
takes injected STT/TTS/LLM ports; tests stub them.

Slices `voice/{llm,stt,tts}/` each expose `port.ts` (interface), adapters, `registry.ts` (`createLlmFromConfig`/`createSttFromConfig`/`createTtsFromConfig`, the only adapter construction besides tests) and an `index.ts`; import slices via the index. `loop.ts` keeps the WS-facing `VoiceLoop`; turns run in `turn-runner.ts` (llm hops + persistence), `speech-pipeline.ts` (sentence tts + framing), `tools.ts`, `metrics.ts`.

- Provider pick: `stt.provider`/`tts.provider` = `remote` | `builtin`, defaulting to `builtin` when no `base_url` is set (`voice/providers.ts`). Builtin workers spawn by absolute path from `vendor/voice/` beside the binary (dev: TS sources in `voice/builtin/`); models pull sha256-verified into `files.data_dir/models` on first use (`voice/builtin/models.ts`). Vendor dir built by `build/vendor-voice.ts` (`mise run voice:vendor`), staged into releases by `build/release.ts` and into the desktop bundle via electrobun `copy`. The model cache is manageable three ways over the same `builtin/models.ts` primitives: `di models [list|pull|clear]` (cli.ts), `GET|POST|DELETE /v1/voice/models` (pull → POST /pull; app.ts wires providers + dataDir), and the Settings → voice pane `ModelPackFiles` server row.
- Engine cores (kitten api, sherpa session, manifest/download core) live in `packages/voice-engines/`, shared with the browser workers in `apps/web/src/lib/voice/`.
- Transport is streaming WS frames, but recognition is utterance-buffered (client VAD delimits; parakeet has no streaming endpoint). Builtin sherpa STT is streaming-native and serves both the buffered and streaming ports.
- Remote TTS responses are WAV; the server decodes and resamples to 24k PCM16 regardless of provider sample rate. Builtin TTS emits Float32 24kHz directly.

## Test mode driving recipe

The fastest way to exercise the whole app without a browser:

```sh
bun run packages/evals/mock-provider/main.ts --port 9000 &         # mock provider, no keys
DI_TEST_MODE=1 bun run apps/server/src/cli.ts --config config.yaml
bun run apps/server/src/cli.ts --config config.yaml --check    # validate config + probe providers
```

1. `curl -s $DI_URL/v1/test/ping` must return `{"testMode":true}`; if it 404s, test mode is off.
2. `POST /v1/sessions` with `{title, mode, duration_min}` (duration 5..120, mode `interview|coach`). Response is 201 with a uuid `id`.
3. Voice over WS: open `GET /v1/sessions/:id/voice` as a WebSocket, send binary frames (4-byte big-endian seq + PCM16LE mono 16k), then `{t:"utterance_end"}`; expect `user_transcript` → `agent_transcript` → `agent_speaking on` → tts chunks (binary framing; b64 `{t:"tts"}` is the accepted fallback on the client) → `agent_speaking off`. Control messages: `{t:"mute",muted}`, `{t:"interrupt"}` (b64 `{t:"audio",seq,pcm}` frames accepted as fallback). Contracts: `packages/shared/src/voice.ts`.
4. Text turns: `POST /v1/sessions/:id/turns` with `{id: uuid, seq, speaker: user|agent, text, created_at: ISO, source: voice|text}`.
5. Assert via `GET /v1/test/state` (sessions + reports) and `GET /v1/test/events?session_id=...` (voice loop lifecycle + agent turns) or `GET /v1/test/pipeline/:id` (ordered STT/LLM/TTS stage view).
6. Round-trip checks: `PUT`/`GET /v1/sessions/:id/tools` (per-tool content map, `Record<toolId, state>` — the voice loop's `read_<id>`/`update_<id>` tools resolve against it) and `POST`/`GET /v1/sessions/:id/report`.

Full-stack test with real voice (no cloud STT/TTS): `scripts/local-voice-stack.sh`
starts parakeet STT (:9003), pocket-tts (:9004) behind an OpenAI-compatible
shim (:9005). Then `source scripts/dev-env.sh` (Bifrost LLM via keychain key,
never on disk) and start the server. See `scripts/pocket-shim.ts` for why the
shim exists.

`mise run e2e` starts its own test-mode stack (needs `mise run build`).
`mise run smoke` hits `$DI_URL/v1/test/smoke`
(test-mode only).
