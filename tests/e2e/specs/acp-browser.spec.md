# e2e: acp browser golden path

The overhaul doc's definition of done, adapted to typed input for headless
runs: the page selects the ACP driver (browser audio + server ACP agent),
the fake agent echoes, and the round trip renders in the transcript. The
ws-level path is covered by `acp-bridge.spec.ts`.

## typed turn through the ACP driver streams an agent reply into the transcript

Seed the ACP brain pick (`di.brain=acp`, server reports `acp` in health),
start a job-interview session from `/setup`, and let the scenario kickoff
open the conversation: the fake agent's echo of the scenario prompt lands
in the transcript without a user turn. Type one user turn; the agent's
streamed echo renders, and both turns are persisted server-side.
