# Screen: Mic check (`/{-$locale}/check`)

A standalone pre-flight check for microphone permission and signal. It is
reachable from the navbar menu and is safe to open without a session.

## ASCII mockup

```
+------------------------------------------------------------------+
| di.                                                     [gh] [=] |
|                         PRE-FLIGHT                               |
|                 does the room hear you?                          |
|                                                                  |
|              +--------------------------------------+            |
|              |               (orb)                  |            |
|              |             [ listening ]            |            |
|              |      |||| ||||||| |||| |||           |            |
|              |  01 start   02 speak   03 read meter |            |
|              |      [microphone] [model] [voice]      |
|              [ stop ]                |            |
|              +--------------------------------------+            |
+------------------------------------------------------------------+
```

## Behavior

- Nothing starts until the user presses `start mic check`.
- `getUserMedia` runs locally; audio is analyzed with an `AnalyserNode` and is
  never recorded or uploaded.
- The orb and status pill move through idle, waiting, listening, blocked and
  unavailable states. The meter reflects live RMS level and retains a faded
  peak.
- `stop` closes the microphone stream and audio context. Unmounting the route
  performs the same cleanup.
- `?mic=denied` is reserved for the blocked design state; the live permission
  result remains authoritative.
- Readiness chips summarize microphone, model and voice readiness. In server
  mode the model and voice chips read `GET /v1/health`; in client-only mode
  they reflect the configured browser provider profile.
- When reached as step 2 with `?session=<id>`, `begin interview` unlocks once
  the microphone has passed and the model/voice checks are ok, then enters
  `/interview/[id]`. `continue by typing` is always available as the forward
  path for blocked microphones, degraded voice readiness or text-first users.
  Without the session param the page remains a standalone microphone check.

## Responsive

- Single centered column at 375px and 1440px. The framed card and meter stretch
  to the smaller viewport with 20px page gutters.
