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
|              |              [ stop ]                |            |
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
- When reached as step 2 with `?session=<id>`, `begin interview` unlocks while
  the mic check is live and enters `/interview/[id]`. `continue by typing` is
  always available as the forward path for blocked microphones or text-first
  users. Without the session param the page remains a standalone microphone
  check.

## Responsive

- Single centered column at 375px and 1440px. The framed card and meter stretch
  to the smaller viewport with 20px page gutters.
