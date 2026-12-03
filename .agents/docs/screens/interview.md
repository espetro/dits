# Screen: Interview (`/interview/[id]`)

Revision 3 night stage. The global dark `AppNav` stays at the top and the interview itself is a single fixed viewport beneath it: a large central voice orb, live status and caption, a right transcript drawer, an optional left workspace drawer, and a floating bottom dock. Nothing scrolls at page level.

## ASCII mockup

```
+---------------------------- desktop, drawer open ---------------------------+
| di.                                                         github  menu  |
+-----------------------------------------------------------------------------+
|                                                         | transcript        |
|                      (( large orb ))                    | agent · voice     |
|                                                         |  ...              |
|                       LISTENING                         | you · text        |
|              Q2 · evidence       04:12 / 20:00          |  ...              |
|                                                         |                   |
|        Tell me about a time you changed how             |                   |
|        a team worked, not just what it shipped.         |                   |
|                                                         |                   |
|                                                         |                   |
|                  tap the orb to interrupt               |                   |
|              [ mic | type | input... | transcript | workspace | end ]       |
+-----------------------------------------------------------------------------+

+-------------------------------- mobile -------------------------------------+
| di.                                                         github  menu  |
+-----------------------------------------------------------------------------+
|                      (( large orb ))                                        |
|                       LISTENING                                             |
|              job interview       04:12 / 20:00                              |
|        Tell me about a time you changed...                                  |
|                                                                             |
|                  tap the orb to interrupt                                   |
|              [ mic | type | transcript | workspace | x ]                    |
+-----------------------------------------------------------------------------+

Mobile transcript is a bottom sheet inside the session viewport rather than a static right rail.
Mobile workspace is a full width overlay with an explicit close button.
```

## Zones

### Global navigation

`__root.tsx` keeps `AppNav` mounted and passes its dark variant on `/interview/*`. There is no separate callbar. Session metadata that used to live in the callbar moves directly under the orb: question count or session title on the left, elapsed and total time on the right.

### Night stage

The stage is a three row grid centered in the remaining viewport.

- Row one: the canvas `Orb`, sized with `min(42vh, 440px)` and constrained on narrow screens. The orb is a button. Activating it calls the voice driver's interrupt path.
- Row two: mono uppercase status word, then a compact metadata row. The timer is anchored to `session.started_at` when the interview has begun, falling back to mount time for older sessions without a start timestamp. It turns salmon during the final two minutes, and reaching zero navigates to `/finish/[id]`.
- Row three: the live caption in large light type. The caption is the latest agent turn, falling back to the structured question and then the preparing copy. Words resolve with a staggered blur reveal through the shared `.caption-word` motion primitive. Reduced motion disables the animation.
- Agent supplied hints beyond the first render as small subdued chips beneath the caption.
- Voice errors keep the retry control directly under the metadata row in addition to the global toast action.

### Transcript drawer

The transcript drawer is open by default on every viewport. On desktop (`lg` and up) it is a 360px right rail with a night border, mono uppercase `transcript` label, and the shared `TranscriptPane` in dark mode. Closing it slides the rail out and expands the stage back toward center.

Below `lg`, the drawer is a bottom sheet covering roughly half the session viewport, also open by default. The dock and hint stay above it. `?drawer=0` (or the dock toggle) closes it on any viewport.

### Workspace drawer

The ToolDock is not part of the stage. When the session has tools, the dock exposes a workspace button that opens a left drawer. On desktop it is a 430px light workspace rail. On small screens it becomes a full width overlay inside the session viewport. The drawer has a close button, while the dock button toggles it.

Inside the workspace the existing registry-driven `ToolDock` is unchanged: notes, code, whiteboard or custom session tools, tab overflow, and the active tab in `?tool=`.

### Bottom dock

A floating rounded night pill stays bottom center of the available stage area. When the desktop transcript or workspace drawer is open, the dock centers within the remaining stage rather than beneath the drawer.

Controls left to right:

- mute or unmute microphone, reflected in `?muted=1`
- switch to typing, which expands the inline input and focuses it
- expanding typed input, using the vendored `Input`; Enter submits and the input remains open for the next turn
- transcript drawer toggle
- workspace drawer toggle when the session has tools
- end interview, salmon; on small screens this becomes an X icon to preserve space

The hint line above the dock says `tap the orb to interrupt`. If no question arrives after the slow-start grace period it becomes the type instead action.

## Behavior

Nothing scrolls at page level. The transcript and workspace panes scroll internally.

Typed input is the deterministic first-run baseline. Submitting uses `voice.sendText` when client-only, connected, connecting or reconnecting. The server driver queues input submitted before the websocket pipeline finishes connecting and flushes it on connect. When voice is idle or errored, submit uses `POST /v1/sessions/:id/turns` as the degraded path write. Neither mic permission nor the wasm voice model download gates interview entry or completion.

Text-only degradation is preserved. A mic capture or vad boot failure keeps the websocket and player alive, marks the session text-only, and typed turns still go over the websocket so they are answered and spoken. The REST fallback remains transcript-only and is used only when the socket itself is down.

The orb interrupt path is explicit. Browser drivers call their existing `interrupt()` implementation. Server drivers stop local playback and send `{t:"interrupt"}` when the agent is speaking. Automatic vad barge-in remains unchanged.

Back navigation and tab close still fire the leave confirmation while the interview is active. Same-path search updates for `tool`, `drawer`, `workspace` and `muted` do not trigger the blocker. Ending early navigates through the existing confirm dialog to `/finish/[id]`.

Voice wiring is otherwise unchanged: websocket plus Web Audio, 16k PCM16 capture, Silero VAD, reconnect with backoff, typed turn queueing, client-only OPFS persistence, and the browser agent loop. Turn pipeline errors still clear after the next successful agent turn, while mic, boot and connect failures remain latched until retry.

Ended-session re-entry is unchanged: finished, reported and discarded sessions render the read-only summary instead of booting a voice socket.

## Responsive

Base styles target 375px. `lg` is the primary layout breakpoint for the side drawers.

Below `lg`, the transcript is hidden unless explicitly opened and becomes a bottom sheet. The workspace becomes a full width overlay. The end control collapses to an icon when needed and secondary dock icons hide while the input is expanded so the pill remains usable at 375px.

At `lg` and above, the transcript defaults open, the stage and dock shift left around it, and the workspace opens as a separate left rail. Opening both drawers centers the stage in the remaining space.

## URL / state

`id` is the session id path param.

Search params are the source of truth for in-call UI state:

- `?tool=editor` selects the active ToolDock tab.
- `?drawer=1` or `?drawer=0` controls the transcript drawer. Absent means open on desktop and closed on mobile.
- `?workspace=1` opens the tool workspace. Absent means closed.
- `?muted=1` mutes the microphone. Absent means unmuted.

The voice websocket URL is derived from the page origin, honoring `VITE_DI_API_BASE`.
