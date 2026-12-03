# e2e: acp bridge

Covers the ACP bridge golden path over the real di server with the fake ACP
agent (`harness/fake-acp-agent.ts`). The server is started with `config.acp`
pointing at the fake agent when `DI_ACP_AGENT=1` is set in the harness
environment; without it the ws tests skip and the 503/health tests still run.

## no acp config 503s the upgrade

A request to `/v1/sessions/:id/acp` without an ACP agent configured is
refused before the websocket upgrade.

## health carries the acp flag

`GET /api/health` reports `acp: boolean` so the SPA can pick the ACP driver.

## golden path over ws: user turn streams a chunked reply and persists both turns

Open `/v1/sessions/:id/acp`, send `{t:"user_turn", text:"hello acp"}`, and
expect streamed `agent_chunk` messages that join to the fake agent's echo,
a `user_transcript` and an `agent_transcript` with `stop_reason: end_turn`,
then both turns persisted via `GET /v1/sessions/:id/turns`.

## kickoff: a prompted session opens without a user turn

A session created with a scenario `prompt` opens the conversation on
connect: the agent's reply streams without any `user_transcript`.
