# Screen: Not found / Error (root fallbacks)

Root fallbacks use the Revision 3 error language: a canvas orb, one plain
sentence, the relevant detail, and forward actions.

## Behavior

- `notFoundComponent`: dim orb, "That page doesn’t exist.", the unmatched path
  in mono, and forward links to `/setup` and `/history`.
- `errorComponent`: warning orb, "Something went wrong.", explicit reassurance
  that session data is saved, the raw error detail in a mono card, retry, and
  `copy for agent`.
- Copy-for-agent uses the local `buildLocalAgentPrompt` helper until the
  backend contract exposes the shared `AppError` + `buildAgentPrompt` surface.
- Both screens mount their own intl shell because they replace the route tree.

## Responsive

- Centered single column at 375px and 1440px; detail blocks wrap and scroll
  horizontally rather than overflowing the page.
