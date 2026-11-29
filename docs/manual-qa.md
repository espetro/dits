# Manual release QA

Automation covers the compiled CLI, the unpacked desktop bundle, provider plumbing, and browser E2E behavior.
This checklist covers the product truths automation cannot prove before publishing a draft release.

## Release candidate setup

Download the draft release assets in a browser rather than copying files out of CI.
Use `di-stable-macos-arm64.dmg` for the supported desktop path.
Use a `di-cli-*.tar.gz` archive for the CLI path.
Treat `di-preview-win-*` and `di-preview-linux-*` desktop artifacts as preview builds, not supported v1 release commitments.

For a real local LLM endpoint, use this minimal yaml shape:

```yaml
server:
  port: 3000
llm:
  provider: openai
  base_url: http://localhost:8317/v1
  model: kimi-for-coding/k3.1-pro
```

Omit `stt` and `tts` to exercise the bundled on-device voice engines.
The builtin voice pack is English-only for v1.
If the local endpoint requires a key, set `llm.api_key` or use Settings in the app; server-saved Settings override yaml on later runs.
The Kimi/MiniMax coding endpoint is an LLM endpoint only in the current QA setup, so it does not replace STT/TTS unless it also exposes OpenAI-compatible audio routes.

## CLI install and first run

1. Install through mise with `MISE_MINIMUM_RELEASE_AGE=0 mise exec 'github:espetro/dits[matching=di-cli,no_app=true]' -- di`.
2. Confirm mise selects a `di-cli-*` archive, not the macOS desktop `.app.tar.zst` asset.
3. Run `di --check` with the real local endpoint yaml and confirm config, web assets, sqlite, LLM, STT, and TTS report truthful results.
4. Start `di`, open the printed loopback URL in Chrome, and hard-refresh once.
5. Confirm the landing page renders without console errors and the install dialog is absent in the di-served app.

## macOS desktop install

1. Download the dmg in Chrome or Safari so quarantine is applied.
2. Drag the app into Applications and open it from Finder, not from a terminal.
3. Confirm Gatekeeper behavior is acceptable for the release state: signed and notarized for a supported release, or clearly documented as unsigned for a preview.
4. Confirm the desktop shell starts the sidecar, opens the app, and shows truthful running state.
5. Stop and restart the app; confirm the sidecar does not leak or keep the old port occupied.
6. Confirm the app version visible to the shell/update metadata matches the release tag rather than a dirty git describe string.

## Interview product pass

Use Chrome first, then repeat the risky parts in Safari and the desktop-opened browser.

1. Open Settings and save the local LLM endpoint `http://localhost:8317/v1` with a listed coding model.
2. Run the provider test buttons and confirm failures are understandable when the key is wrong, the endpoint is down, or the model id is invalid.
3. Pick on-device wasm voice and explicitly accept the model download consent.
4. Wait for the model pack download to finish and confirm the downloaded state survives reload.
5. Create an interview, allow microphone permission, and speak one full answer.
6. Confirm user transcript, agent reply, audible TTS, and transcript persistence.
7. Interrupt the agent while it is speaking and confirm barge-in stops playback without losing the session.
8. Deny microphone permission in a fresh profile and confirm typing still works.
9. Disconnect Wi-Fi or stop the local endpoint mid-turn and confirm the turn fails visibly instead of hanging or silently disappearing.
10. Finish the interview, generate the report, reload the page, and verify the report and transcript are still in local history.

## Static public demo pass

1. Open the Cloudflare Pages/public build in a browser.
2. Confirm the install dialog appears there and shows the release download, the mise command, and the Windows/Linux preview disclosure.
3. Exercise the public demo path with the managed endpoint manually because Turnstile may reject headless automation.
4. Confirm the client-only interview path gives a visible error when no endpoint is configured and does not pretend voice is available.

## Audio quality pass

Run once with speakers and once with headphones.

1. Check whether the microphone hears the agent's own TTS and causes echo or self-interruption.
2. Check whether transcription starts promptly and whether endpointing waits too long after speech.
3. Check whether TTS playback sounds clipped at sentence boundaries.
4. Check whether builtin English-only disclosure is visible before a user relies on another language.
5. Record actual latencies with `mise run bench` and `BENCH_WASM=1 mise run bench:browser`; compare the numbers with prior runs rather than judging only by feel.
