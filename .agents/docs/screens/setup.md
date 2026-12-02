# Screen: Setup (`/{-$locale}/setup`)

Setup remains the session configuration screen while it is progressively
restyled onto Revision 3 tokens. Scenario cards are the primary zero-knob
path and cover job interviews, exam prep, language drills, sales calls,
negotiation and a custom prompt; advanced controls stay collapsed.

## Behavior

- URL state is shareable and replace-only: `?persona=<scenario-id>` selects a
  scenario, `?tone=warm|direct|adversarial` maps onto the internal
  friendly/neutral/challenging tones, and `?len=10|20|30|45|60` selects the
  duration in minutes.
- Applying a scenario still writes its prompt into the custom prompt textarea.
- Scenario rows select the rehearsal but do not start it. The single
  `continue` action creates the session and moves forward to `/check?session=<id>`.
  The explicit advanced validation link still uses `/validate/[id]`.
- Client-only mode keeps the provider warning and document-upload limitation;
  sessions are created in OPFS in that runtime.
- Microphone selection stays in advanced options; the standalone `/check`
  route is the Revision 3 preflight surface.

## Responsive

- Scenario cards are one column at 375px, two at `sm`, three at `lg`.
- Advanced sections collapse into single-column grids on mobile.
