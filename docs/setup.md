# Setup guide

Get **di.** running locally and start your first interview.

## 1. Get the app

### Option A: install the CLI with mise

Tagged releases publish the CLI as GitHub release assets, and mise downloads
those assets directly through its `github:` backend:

```sh
MISE_MINIMUM_RELEASE_AGE=0 mise exec 'github:espetro/dits[matching=di-cli,no_app=true]' -- di
```

The command is unpinned so it uses the latest release. `matching=di-cli` is
required because the release also contains desktop app bundles; without it
mise can pick the macOS `.app` archive instead of the command-line archive.
`MISE_MINIMUM_RELEASE_AGE=0` bypasses mise's 24h release-age gate for a
just-tagged release.

### Option B: download an archive manually

Every tagged release ships `di-cli-<version>-<platform>-<arch>.tar.gz` for
Linux and macOS (x64 and arm64) plus Windows x64. Grab the matching archive
from [GitHub Releases](https://github.com/espetro/dits/releases):

```sh
tar xzf di-cli-<version>-<platform>-<arch>.tar.gz
cd di-cli-<version>-<platform>-<arch>
./di --check   # or di.exe --check on Windows
./di
```

The archive bundles the compiled `di` binary, the built web SPA, builtin voice
engine payloads, and a reference `config.example.yaml`. No `bun install` or
build step is needed.

The supported v1 desktop app is macOS arm64 (`di-stable-macos-arm64.dmg`).
Windows and Linux desktop artifacts are published as `di-preview-*` builds:
downloadable for evaluation, but not yet part of the supported release gate.

### Option C: build from source

Requires [bun](https://bun.sh) and [mise](https://mise.jdx.dev).

```sh
curl -fsSL https://bun.sh/install | bash
curl -fsSL https://mise.jdx.dev/install.sh | sh

git clone https://github.com/espetro/dits.git dits
cd dits
bun install
mise run build   # builds the web SPA into apps/web/dist/client
```

## 2. Configure a provider

In server-hosted mode you can open Settings in the app and save provider
settings there; the server database then overrides yaml for future runs. For
headless or first-run yaml setup, copy the example config and edit it:

```sh
cp config.example.yaml config.yaml
```

For a real interview, point each provider block at any OpenAI-compatible endpoint.
Example with OpenAI:

```yaml
llm:
  provider: openai
  base_url: https://api.openai.com/v1
  api_key: sk-...
  model: gpt-4o

stt:
  base_url: https://api.openai.com/v1
  api_key: sk-...
  model: whisper-1
  mode: buffered

tts:
  base_url: https://api.openai.com/v1
  api_key: sk-...
  model: tts-1
  voice: alloy
```

The same shape works against a local Ollama or vLLM server: set `base_url` to your
local endpoint and drop `api_key` if the server doesn't need one. `embeddings` is
optional and only needed if you want to upload documents (CV, JD) for retrieval
during the interview.

Voice interviews run over the server's own WebSocket voice loop; no extra
service is needed beyond the STT/TTS endpoints above. For fully local real voice,
`scripts/local-voice-stack.sh` brings up a parakeet STT (:9003) and pocket-tts
(:9004, shimmed at :9005) stack via process-compose.

Builtin on-device STT/TTS is English-only in v1; use remote OpenAI-compatible
voice providers for other languages. Manual release QA steps, including a real
interview against the local coding-plan endpoint, live in
[`docs/manual-qa.md`](manual-qa.md).

Validate config and provider connectivity before starting the server:

```sh
./di --config config.yaml --check
# or, from source: bun run apps/server/src/cli.ts --config config.yaml --check
```

Full key-by-key reference: [`.agents/docs/config-reference.md`](../.agents/docs/config-reference.md).

## 3. Run your first interview

```sh
./di --config config.yaml
# or, from source: bun run apps/server/src/cli.ts --config config.yaml
```

Open `http://localhost:3000` (or whatever `server.port` you set), pick a preset or
paste your own prompt, optionally upload a CV/JD, set a duration, and start. You'll
get a live voice interview, then a transcript and a scored report saved to local
history.

## Troubleshooting

- **Port already in use**: the server binds `server.port` (default `3000`), the
  mock provider `9000`. Override the server port with
  `DI_SERVER__PORT=<port>` or edit `config.yaml`; kill strays with
  `lsof -ti :PORT | xargs kill`.
- **`--check` fails on llm/stt/tts**: the provider endpoint isn't reachable. For
  offline use, start the mock provider first and point `base_url` at
  `http://localhost:9000/v1`.
- **Voice fails in the browser**: mic permissions are required for voice; the
  interview still works over the "type" text path. Check the `stt`/`tts`
  endpoints with `--check`.
- **Blank UI**: the server only serves the SPA if `apps/web/dist/client` exists. If
  you built from source, run `mise run build` first.
- **Config errors name the exact key** (e.g. `config.llm.model: ...`). Bad env
  overrides report the effective key path too.
