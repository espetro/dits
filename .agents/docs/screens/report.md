# Screen: Report (`/{-$locale}/report/$id`)

The report keeps the existing scoring model and adds the Revision 3 moments
minimap. It uses the shared light theme and recessed-card framing.

## Behavior

- Loading keeps the explicit scoring state, including the slow-load hint.
- Failure keeps inline retry plus the global toast.
- The score bento shows overall score, coverage and session metadata.
- `?moment=N` and `?t=<seconds>` are URL state. The moments minimap pins one
  marker per evidence item over a fixed waveform-style strip, colored by
  verdict (`worked`, `improve`, `drop`). Clicking a pin replaces the URL
  search params, moves the playhead-style position line, updates the detail
  figure and scrolls the matching evidence row into view.
- Pins use real turn timing (`started_ms`/`ended_ms`) when present. Older
  turns without timing fall back to evenly distributed report-order positions.
  A `t` deep link selects the nearest timed moment; untimed sessions ignore it.
- `practice the weak spot` seeds coach mode and navigates forward to `/setup`.

## Responsive

- Single column at 375px. At `md` the score bento becomes three columns.
- Minimap markers overlay the strip horizontally and keep enlarged press
  targets through the row hit area; at 375px the strip compresses but the
  detail figure remains full width.
