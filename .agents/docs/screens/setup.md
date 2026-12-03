# Screen: Setup (`/{-$locale}/setup`)

Setup is the first step of the Revision 3 two-step forward path. Scenario
rows are the primary zero-knob path and cover job interviews, exam prep,
language drills, sales calls, negotiation and a custom brief; advanced
controls stay collapsed.

## Behavior

- URL state is shareable and replace-only: `?persona=<scenario-id>` selects a
  scenario, `?tone=warm|direct|adversarial` maps onto the internal
  friendly/neutral/challenging tones, and `?len=10|20|30|45|60` selects the
  duration in minutes.
- Scenario rows select the rehearsal but do not start it. The scenario prompt
  is combined with the optional context textarea when the session is created;
  the textarea itself stays candidate context rather than being overwritten.
- Tone and length are segmented pill controls in the main card. The live
  summary sentence recomposes the selected persona, tone and duration.
- Advanced options carry the brain pick: "built-in" (the provider pipeline)
  or "ACP agent" (the server's ACP subprocess). The ACP option is disabled
  unless `/api/health` reports `acp: true`; the pick persists in
  `di.brain` and selects the interview's voice driver.
- The single `continue` action creates the session and moves forward to
  `/check?session=<id>`. The explicit advanced validation link still uses
  `/validate/[id]`.
- Client-only mode keeps the provider warning and document-upload limitation;
  sessions are created in OPFS in that runtime.
- Microphone selection stays in advanced options; the standalone `/check`
  route is the Revision 3 preflight surface.

## Responsive

- At 375px setup is a single column: scenario list first, configuration card
  second. At `lg` it becomes the two-column prototype composition.
- Scenario rows keep a fixed-height hit target so the recessed selection well
  can slide without measuring the DOM. Advanced sections collapse into
  single-column grids on mobile.
