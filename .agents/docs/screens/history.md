# Screen: History (`/{-$locale}/history`)

History is again a standalone route. The old settings-pane deep link
`?settings=1&pane=history` redirects here so existing links keep working.

## ASCII mockup

```
+------------------------------------------------------------------+
| di.                                                     [gh] [=] |
|                                                                  |
| history                                       [select] [export]  |
| every rehearsal lives here first.                                |
|                                                                  |
|   +----------------------------------------------------------+   |
|   | [ ] system design    interview  45m   reported      trash|   |
|   | [x] frontend loop    interview  30m   finished      trash|   |
|   +----------------------------------------------------------+   |
|                                                                  |
| select mode:  [select all] [delete 2] [export selected] [cancel] |
+------------------------------------------------------------------+
```

## Behavior

- Rows come from the `SessionStore` port, so the route works against the di
  server and the client-only OPFS store with the same semantics.
- A row opens `/report/$id` for reported sessions, `/finish/$id` for finished
  sessions and `/interview/$id` for live sessions.
- URL state is the source of truth: `?persona=<slug>` filters rows;
  `?select=1` enables selection; `?sel=id,id` stores the selected ids;
  `?confirm=delete` opens the destructive confirmation; `?export=1` starts an
  export flow.
- Selection supports undoable deletion: rows are removed after a short delay
  and the bottom-center toast offers undo. No server soft-delete is required.
- Export assembles a JSON bundle client-side until the backend contract lands.
- Empty state explains that finished sessions appear here and links forward to
  `/setup`.

## Responsive

- At 375px rows stack title/status/meta and checkboxes remain visible.
- At `md` and up rows are table-like and row actions appear on hover/focus.
