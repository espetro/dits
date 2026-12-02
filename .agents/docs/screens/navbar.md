# Screen: Navbar (Revision 3)

Mounted in `__root` on every route. The bar is 64px, sticky, warm off-white in
the light theme and near-black inside the live interview theme. It contains the
`di.` wordmark, a GitHub icon link opening a new tab, and one menu button.

## ASCII mockup

```
+------------------------------------------------------------------+
| di.                                                     [gh] [=] |
+------------------------------------------------------------------+
                                                          +------------------+
                                                          | + new session    |
                                                          | o ongoing session|
                                                          |   title    07:42 |
                                                          | ---------------- |
                                                          | clock history    |
                                                          | wave mic check   |
                                                          | gear settings    |
                                                          +------------------+
```

## Behavior

- The wordmark links to the locale-preserving landing route.
- The menu is the only forward navigation surface. Items: New session
  (`/setup`), Ongoing session (`/interview/$id`, only while a store session is
  `interviewing`, with elapsed time and a salmon live dot), History (`/history`),
  Mic check (`/check`), and Settings (opens the URL-driven settings dialog).
- Current destinations use `aria-current="page"` when the pathname matches.
- System/seam status no longer occupies the navbar. Status belongs inline in
  session and check surfaces.
- The locale switcher is hidden while the navigation is rebuilt; locale URLs
  still work.

## Responsive

- The bar is horizontal at 375px and 1440px; the menu is the same dropdown on
  both. Tap targets are at least 40px.
