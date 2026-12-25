# Asking the website from another app

Another web app can send someone to todospace to choose a task or to report one, and get the answer
back in its own address. These are 256t return-URL callbacks (`#r1.`, version 1). The site says
which it answers at `/.well-known/256t-app.json`, which any site's page may read.

Open the website with these query parameters:

| Parameter | Value |
| --- | --- |
| `return` | Where to come back to: an exact `https:` address (or `http:` on this computer), with no fragment and no credentials, at most 2,048 characters |
| `state` | A new random value for each request, 22 to 64 characters from `[A-Za-z0-9_-]` |
| `verb` | `pick`, to choose a task (also when it is left out), or `report`, to report one |

For `report`, the fragment may give the form its first text: `#title=…&body=…`, form-encoded. It is in the
fragment so that no server sees it.

```
https://todospace.example/?return=https%3A%2F%2Fapp.example%2F&state=n4bd2OspS7vVsEZr8Hc7Qw&verb=report#title=Fix%20the%20gate
```

The page takes the request out of its address, shows which origin asks and what it will be sent, and
waits. Signing in and choosing an organization come first, if they are needed. A request is kept for that
tab for an hour. Nothing is reported or sent until the person clicks.

The answer is at `return`, as `#r1.` and a payload in base64url:

| `result` | When |
| --- | --- |
| `{"ok": {"task": {"organization", "id", "title", "url"}}}` | A task was chosen or reported |
| `{"cancelled": true}` | The person went back without |
| `{"error": {"code": "unsupported_verb", "message"}}` | todospace does not do what was asked |

The person may also stay on todospace, and then no answer comes. Check `state` and `from` before using an
answer, as the callback rules say; Fragment Kit's `createCallbacks` does. The answer gives no access:
reading the task takes a credential of the app's own.
