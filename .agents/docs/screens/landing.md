# Screen: Landing (`/`, `/{-$locale}`) — Revision 3

The landing is a single typographic thesis plus a compact mechanism
demonstration. `/` is the English page and locale prefixes still resolve, but
the visible locale switcher is hidden while navigation is rebuilt.

## ASCII mockup

```
+------------------------------------------------------------------+
| di.                                                     [gh] [=] |
|                                                                  |
|       rehearse the conversation with a [hiring manager]          |
|                                                                  |
|     a voice-first practice partner that runs on your machine.    |
|                                                                  |
|                      ( grill me -> )                             |
|                     download the app (public only)               |
|                                                                  |
|        +------------------------------------------------+        |
|        | YOU  at my last company we cut rollbacks to     |        |
|        |      [one in twenty] after a pilot.            |        |
|        |              -------o------                    |        |
|        | THEM one in twenty. what was it before...?     |        |
|        +------------------------------------------------+        |
+------------------------------------------------------------------+
```

## Behavior

- The persona chip rotates through hiring manager, investor, examiner and
  customer. Rotation stops under `prefers-reduced-motion`.
- `grill me` remains the primary forward path to `/setup` on hosted, desktop
  and static builds.
- On the public static build, `download the app` opens the install dialog. The
  link and dialog never mount on the di-served build.
- The mechanism card demonstrates answer highlighting and follow-up pressure;
  it is presentational, not a live transcript.

## Responsive

- The clamp-scaled headline wraps at 375px without horizontal scrolling.
- The mechanism connector is hidden below `md`; the two bubbles stack.
