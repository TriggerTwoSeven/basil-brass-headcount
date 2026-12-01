# Architecture

Next.js 15 (App Router, TypeScript) on Vercel. Everything business-critical is deterministic TypeScript; the LLM only reads a guest's words.

```
Excel / JSON ──> validate.ts ──> engine.createState ──> outbox (queued)
Guest reply ──> /api/events/:id/replies or /api/inbound ──> reply stored (unparsed)
advance(id): parse new replies (LLM, validated, keyword fallback) -> CAS write
             -> engine.step (apply replies in order, reminders, close) -> CAS write
             -> deliver queued emails (idempotent claim) -> CAS write
```
## Modules (`lib/`)
- `validate.ts` workbook/JSON -> validated event + guests or a full error list
- `parseReply.ts` LLM tool-use (schema, 8s timeout) + keyword fallback; output sanitised (plus-ones clamped 0..10, low confidence => unclear, opt-out detected deterministically)
- `engine.ts` pure state machine: guest phases AWAITING, CLARIFYING, YES, NO, OPT_OUT, UNCLEAR_FINAL; reminders; close
- `allocate.ts` pure seating (VIP first, reply order, whole parties)
- `report.ts` snapshot + final email body; `templates.ts` fixed email text (no LLM-written emails)
- `service.ts` orchestration, compare-and-swap writes, delivery, inbound matching, views
- `mail.ts` log / live (Resend) transport with allowlist and send-time re-checks; `store.ts` memory / file / Postgres

## Guarantees and how they are enforced
- Never email the caterer: the single `queue()` function refuses any recipient that is not this event's guest or host.
- Subject prefix: added only in `queue()`.
- Never email declined/opted-out guests: checked when queued and again when sent.
- Idempotency: unique key per email (`invite:G1`, `reminder:G1:2`, `final`), claim-before-send, `message_id` dedup on inbound.
- Concurrency: every write is compare-and-swap on a version; a loser retries on fresh state.
- Durability/restart: all state is persisted; `advance` resumes from it (tested with a fresh store instance on the same directory).
- Timing: exact-time triggers are done lazily (every read/reply advances the event) plus `/api/tick` for an external pinger.

## Known deviations from the master prompt (honest list)
- Storage is a versioned JSON document per event (Postgres `jsonb` or file), **not a normalised relational schema**; `DATABASE_SCHEMA.md` gives the logical model. Chosen for CAS simplicity and Vercel deploy; reversible.
- No Redis job queue; durability comes from persisted state + idempotent re-execution.
- **No authentication.** The assignment requires the live link to open without a login. Event data is reachable by event ID. Mitigations in place: optional inbound secret, no secrets in client code, file size/guest-count caps, per-guest reply cap. There is **no request rate limiting** yet. Add auth before real guest data is used.
- No Gmail/Graph inbound poller or OAuth; inbound is a webhook. Provide credentials and a provider choice to wire one.
- No Docker/monitoring/backups configured beyond `/api/health`; rely on the Postgres provider's backups.

## Added since the first version
- **Gmail:** `lib/google.ts` (OAuth code flow, refresh tokens, send, inbox poll, bounce detection). Live sending is OFF by default and limited to an allowlist plus the connected address; reserved test domains (example.com, .test) are never emailed. The Gmail API only says a message was accepted, so bounces are read back from the inbox and the email is marked `bounced`.
- **Replies to guests:** after a clear reply, an acknowledgment (`ack`). If the guest asked something, `lib/compose.ts` writes an answer at temperature 0.5 from a fixed list of facts; the text is cleaned (no links/addresses, no seat promises) and anything unanswerable is flagged to the host. Never sent to declined or opted-out guests; max 3 automatic replies per guest.
- **Checks before sending:** domain existence check (DNS) in the review step.
- **Local-only endpoints:** Settings, Google connect and key setup refuse non-localhost requests and production. **A deployed instance therefore cannot connect Gmail through the UI**; production sending would need a hosted OAuth redirect URI and authentication first.
