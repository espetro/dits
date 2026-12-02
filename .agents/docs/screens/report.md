# Screen: Report (`/{-$locale}/report/$id`)

The report keeps the existing scoring model and adds the Revision 3 moments
minimap. It uses the shared light theme and recessed-card framing.

## Behavior

- Loading keeps the explicit scoring state, including the slow-load hint.
- Failure keeps inline retry plus the global toast.
- The score bento shows overall score, coverage and session metadata.
- `?moment=N` is URL state. The moments minimap pins one bar per evidence item
  in report order, colored by verdict (`worked`, `improve`, `drop`). Clicking a
  pin replaces the URL search param, updates the detail figure and scrolls the
  matching evidence row into view.
- Pins sit at turn-order positions because per-turn timestamps are not yet in
  the backend contract. Playback and the `t` param stay hidden/disabled until
  turn timing lands.
- `practice the weak spot` seeds coach mode and navigates forward to `/setup`.

## Responsive

- Single column at 375px. At `md` the score bento becomes three columns.
- Minimap pins flex horizontally and remain at least 44px tall as touch targets.
