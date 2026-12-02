# ACP manual QA (2026-12-02)

Environment: `di` server on :4600 with `acp.command` pointing at the fake ACP
agent (`tests/e2e/harness/fake-acp-agent.ts`), mock provider on :4610, built
SPA from `apps/web/dist/client`, Chromium via playwright-cli with
`--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`.

## Golden path (ACP brain)

1. Landing renders at 1440x900 with no console errors.
2. Setup: advanced options -> brain picker shows `built-in` and `ACP agent`;
   `ACP agent` is enabled (server reports `acp:true` in `/api/health`).
3. Selecting `ACP agent` and continuing persists `di.brain=acp`,
   `di.server-acp=true`, `di.server-reachable=true` in localStorage.
4. Mic check page: fake mic passes all three checks (microphone, model,
   voice); the orb animates while listening.
5. Interview: the ACP driver connects over `/v1/sessions/:id/acp`. The
   scenario kickoff lands as an agent turn (`echo: run a realistic job
   interview...`) without a user turn.
6. A typed turn (`I led a team of five engineers...`) reaches the agent and
   its echo streams back into the transcript and the live caption.
7. Server-side persistence: every user/agent turn is in
   `GET /v1/sessions/:id/turns` with correct speaker, text, seq and timing.
8. End interview -> end early navigates to `/report/:id`; the report page
   renders the score bento (overall 7.5/10, coverage 60%), the moments
   minimap, and per-competency score bars with cited evidence.
9. The report persists: `GET /v1/sessions/:id/report` returns the same
   `overall_score` and competencies after reload.
10. No browser console errors or warnings across the whole flow.

## Transcript drawer default (decision: open by default)

- Desktop (1440px): the right rail is open on a fresh interview load;
  `aria-pressed=true` on the dock toggle.
- Mobile (375px): the bottom sheet is open on a fresh interview load;
  `aria-pressed=true`.
- The dock toggle closes it on both viewports (`?drawer=false` in the URL,
  sheet slides away) and reopens it.

## Scenario chips

- `job interview` (default): kickoff + typed turn + report, covered above.
- `language drill`: starts an ACP session, kickoff echo lands, drawer open,
  no console errors.

## Notes

- The fake ACP agent echoes every prompt, so the transcript shows `echo:`
  prefixes; that is the test double, not the product copy.
- The mock provider's canned report is what the report page renders; a real
  ACP agent would produce the same `ReportSchema` shape through the same
  `POST /v1/sessions/:id/report` route.
- `speechSynthesis` is available in the QA browser (180 voices), so the ACP
  driver's local TTS path is exercised; audible output was not verified by
  ear in this headless pass.
