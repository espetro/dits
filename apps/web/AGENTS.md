# apps/web/AGENTS.md

TanStack Start SPA. Build output is `apps/web/dist/client` (note: `client`, not
the `dist` root) — `mise run build` builds it.

## Routes (`src/routes/`)

`/`, `/setup`, `/check`, `/validate/$id`, `/interview/$id`, `/finish/$id`,
`/report/$id`, `/history`, `/dev/voice-harness`. The whiteboard/editor are
ToolDock tabs, not routes. Forms
validated against `@di/shared` schemas
(formisch). Update the matching `.agents/docs/screens/*.md` in the same
commit as any route behavior change — a spec enforces `tests/e2e` stays in
sync with these headings too.

## State

nanostores atoms for local/UI state; TanStack Router file routes with `$id`
params. See `.agents/docs/screens/*.md` for the per-route contract.

## Components & design tokens

shadcn/ui is the base component library. Design tokens live in
`src/theme.css` (`@theme` block): the di palette (cream/espresso/persimmon)
plus the shadcn semantic tokens (`--color-popover`, `--color-accent`,
`--color-border`, `--color-primary`, …) mapped onto it. Always style via
those semantic classes (`bg-popover`, `text-muted-foreground`,
`focus:bg-accent`), never raw hexes.

- `src/components/vendor/` holds CLI-fetched shadcn primitives
  (`components.json` aliases `ui` → there). **Never edit vendored files**
  — treat them as generated. Fix at the call site or wrap.
- Never hand-roll a control that shadcn ships (button, input, label, tabs,
  radio-group, select, dialog, dropdown-menu…). Build customs **on top of**
  vendored primitives, in their own module (e.g. `locale-switcher.tsx`
  wraps `Button variant="outline"` + `dropdown-menu`).
- Add new primitives with `bunx shadcn@latest add <name>` from `apps/web/`,
  then commit them as a separate vendor commit. Run `bunx oxfmt` on new
  vendor files (CLI output fails `oxfmt --check` as generated).

## Responsive

Mobile-first: base styles target small viewports; `sm:`/`md:`/`lg:`
progressively enhance. Every route must be usable at 375px and 1440px.
Mobile may need different components than desktop (e.g. Sheet instead of
a static rail, full-screen instead of centered dialog) — build both from
shadcn primitives (`sheet`, `drawer`), never bespoke markup. Update the
matching `.agents/docs/screens/*.md` spec in the same commit whenever a
screen's responsive behavior changes.

## Icons

lucide-react only (project decision). Two exceptions: country flags — lucide ships
none, so the locale switcher uses `circle-flags` SVGs via `unplugin-icons`
(`~icons/circle-flags/<iso>` imports, configured in `vite.config.ts`) — and the
GitHub mark, which uses `simple-icons` (`~icons/simple-icons/github`) because
lucide does not ship brand marks. Do not add other icon sets.

## Voice client (`src/lib/voice/`)

`SpeechDriver` interface: a WebSocket `ServerVoiceDriver` (default), a
`BrowserVoiceDriver` (client-only/static-build fallback) and an
`AcpVoiceDriver` (the overhaul brain: browser audio + server ACP agent).
xstate v5 turn FSM, Web Audio capture (16k PCM16) with client-side Silero
VAD, `PcmPlayer` playback.

- Driver selection (`src/lib/voice/index.ts`): runtime mode (`client-only` forces browser driver) → `VITE_VOICE_DEFAULT` env pin → ACP brain pick (`$brainKind` = "acp" + server reports `acp` in `/api/health` → ACP driver) → probe `/api/health` (reachable → server driver, unreachable → browser driver).
- ACP driver (`acp-driver.ts`): the browser owns the audio (capture → VAD → STT → local TTS) and sends finished utterances as `{t:"user_turn", text}` over `/v1/sessions/:id/acp`; the server holds the ACP agent subprocess. STT resolves per session (wasm engine, BYO endpoint, or Web Speech builtin); TTS is `speechSynthesis` (the `AcpSpeaker` seam is the test stub). The brain pick is an explicit setup-page choice (`$brainKind`, `di.brain`), never a silent takeover of the provider pipeline.
- VAD assets (silero onnx + onnxruntime wasm) are vendored in `apps/web/public/vad/` and must stay committed for offline/local-first use.
- Browser-mode engines (`lib/voice/engines.ts`): stt/tts resolve per session from the `di.voice.*` stores + the model cache — on-device wasm is the default when consent is granted and the models are cached, else builtin Web Speech (stt) / speechSynthesis (tts) / BYO `/v1/audio/speech` endpoint. `models.ts` owns the manifest (`VITE_VOICE_MODELS_BASE`, or `di.voice.models-base` localStorage override) → sha256-verified download → CacheStorage (OPFS fallback); `VoiceConsentDialog` is the one-shot gate, Settings → voice re-arms. Engine workers: `stt/adapters/sherpa/stt-worker.ts` (classic worker; sherpa-onnx zipformer via `importScripts` of the vendored browser build in `public/sherpa/` — the npm package only ships nodejs glue) and `tts/adapters/kitten/kitten-worker.ts` (KittenTTS: phonemizer → tokenizer → ort) — both are thin `expose()` bindings over `stt-api.ts`/`kitten-api.ts` on the wire. `capture.ts` `onFloat32Frame` feeds stt, silero VAD does endpointing + barge-in, `PcmPlayer.writeFloat32` plays the 24kHz tts stream.
- `src/lib/{llm,tts,stt}/` — provider slices (strangler migration, #80): each exposes only its `index.ts` (port + factory + settings test helpers) over private `adapters/`; callers import the slice index, never an adapter. `llm/adapters/openai-compatible.ts` is the `LanguageModelV3` provider; stt/tts endpoint calls go through `relayOrDirectFetch`. The wasm engines live in `tts/adapters/wasm.ts` and `stt/adapters/wasm.ts` (re-exported by the slice indexes) with their workers in `tts/adapters/kitten/` and `stt/adapters/sherpa/`; shared helpers are in `voice/wasm-shared.ts`.
- `src/lib/agent/` — the client-only agent loop (`client-agent.ts`) and report generation. Shares `buildPrompt`/`VOICE_TOOLS`/`describeWhiteboardSnapshot` from `packages/shared/src/interview-agent.ts` with the server loop — errors here must reach `onError`, never resolve silently (ast-grep rule `no-swallowed-agent-errors`).
