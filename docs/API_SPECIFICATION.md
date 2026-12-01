# API

All responses are JSON (the report is CSV) with `cache-control: no-store`. Errors: `{ok:false, error|errors}` with 4xx; a bare 500 page never leaks.

| Method / path | Purpose |
|---|---|
| `POST /api/events` | Create + start an event. Body: multipart `file` (.xlsx), raw .xlsx bytes, or JSON `{event:{...}, guests:[...]}`. `?dry_run=1` validates and returns the parsed preview without starting. 201 `{ok,event_id,guests,close_at,warnings,status_url}`; 400 `{ok:false,errors[],host_notified}`; 409 if the event already exists. Alias: `POST /api/upload` |
| `GET /api/events` | Dashboard list |
| `GET /api/events/:id` | Status: countdown, headcount (provisional or final), guests, statuses, replies, dietary |
| `POST /api/events/:id/replies` | `{guest_id | email, text}` -> interpretation, effect, guest status. Alias: `POST /api/replies` with `event_id` in the body |
| `POST /api/inbound` | Email webhook `{from, subject, text, message_id}`; event from `[EVENT-ID]` in subject, guest from sender; unrelated mail is ignored; duplicates are no-ops. Optional header `x-inbound-secret` |
| `GET /api/events/:id/outbox` | Every email created, with status |
| `GET /api/events/:id/log` | Decision audit trail |
| `GET /api/events/:id/report` | Detailed final report CSV (409 until closed) |
| `GET|POST /api/tick` | Advance all running events (for external schedulers) |
| `POST /api/events/:id/advance` | Demo clock; 403 unless `ALLOW_TIME_TRAVEL=1` |
| `GET /api/health` | store, durability, mail mode, LLM mode |
| `GET /api/activity` | Cross-event activity feed and the aggregated "needs you" list |
| `GET /api/events` | (also advances every running event: reminders, closing, inbox and bounce checks) |
| `POST /api/events/:id/resend` | Send emails held back because the address was not on the allowlist (local only) |
| `GET /api/google/status`, `GET /api/google/connect`, `GET /api/google/callback`, `POST /api/google/test`, `POST /api/google/poll`, `POST /api/google/disconnect` | Gmail OAuth, test email, inbox check (**local only**) |
| `GET/POST /api/settings/mail`, `POST /api/settings/google-client` | Real sending on/off + allowlist; save the Google client (**local only**) |
| `POST /api/dev/llm-key` | Paste an AI key (**local only**) |

Reply result fields now include `interpretation.provider` and `interpretation.has_question`. Email kinds: `invite, reminder, clarification, ack, answer, waitlist, escalation, final`. Email statuses: `queued, sending, sent, logged (recorded only), failed, bounced, suppressed`.
