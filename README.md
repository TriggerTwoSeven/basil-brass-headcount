# Basil & Brass Headcount

**Live:** https://basilbrass-three.vercel.app (open, no login). Source: https://github.com/TriggerTwoSeven/basil-brass-headcount

Automatic RSVP chasing and a reliable final headcount for Basil & Brass Events (Pune).
A host uploads the Excel template; the system invites every guest, chases non-repliers (max 2 reminders), reads free-text replies with an LLM, applies capacity / VIP / waitlist rules in deterministic code, and emails the **host** one `Final headcount` report when the RSVP window closes. It never contacts the caterer.

## Status (read this first)
| Area | State |
|---|---|
| Excel validation, state machine, allocation, reports, API, UI | Built and tested (148 automated tests pass) |
| Email | Gmail OAuth, sending and inbox reading are implemented, tested against a stubbed Google, and verified by hand with a real Gmail account (sent, delivered and bounced mail all confirmed). Real sending is off until you turn it on in Settings, and only reaches your allowlist. **Connecting Gmail works only on your own computer;** a deployed copy has no login, so it cannot do it. Resend and a generic inbound webhook (`/api/inbound`) also exist |
| LLM interpretation | Gemini (structured JSON schema) and Anthropic both implemented, output validated. **Untested against the real APIs** (no key yet); request/response handling is tested with a stubbed `fetch`. The keyword fallback is what the other tests exercise |
| Postgres store | Running live on Neon. Also tested against an in-memory Postgres emulator; file and memory stores are tested |
| Deployment | **Live on Vercel** with Neon Postgres and Gemini (`gemini-3.5-flash`). Emails are in **recorded-only mode** there (`MAIL_MODE=log`); every email is visible at `GET /api/events/:id/outbox`. Timed work (reminders, closing) runs from a self-continuing background tick, verified live with no requests during the window |
| Auth | None. The brief requires an open link with no login wall; see `docs/ARCHITECTURE.md` |

## Run locally
```bash
npm install
cp .env.example .env.local      # optional; defaults are safe (log mode, keyword parser)
ALLOW_TIME_TRAVEL=1 npm run dev # http://localhost:3000, demo clock buttons enabled
npm test                        # 148 tests
node scripts/make-test-data.mjs # regenerate public/test-data/*.xlsx
node scripts/run-scenario.mjs   # replay a scripted 15-guest scenario against the running server (see docs/TEST_DATA.md)
npm run build
```
Open the dashboard, upload `BasilBrass_Input_Template.xlsx` (or use "sample data"), validate, confirm. Use the Reply simulator on the event page to deliver guest replies, and the demo clock to jump to reminders / window close.

## Configuration (`.env.example`)
- `DATABASE_URL` Postgres (needed on Vercel; without it state is not durable there)
- `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-3.5-flash`) (or `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`) reply interpretation; put keys in `.env.local` / Vercel env vars, never in code or chat
- `MAIL_MODE=log|live`, `RESEND_API_KEY`, `MAIL_FROM`, `MAIL_ALLOWLIST` real sending is opt-in and restricted to the allowlist
- `INBOUND_SECRET` protects `/api/inbound`
- `ALLOW_TIME_TRAVEL=1` demo clock (keep off in production)

## Deploy (Vercel)
1. Push to a public GitHub repo (no secrets are committed; `.env*` is git-ignored).
2. Create a Postgres database (Neon or Vercel Postgres); set `DATABASE_URL`.
3. Import the repo in Vercel, set env vars. Keep `MAIL_MODE=log` until you deliberately enable live mail.
4. Timers: Vercel has no always-on process, so `lib/scheduler.ts` keeps a tick alive while any event is open (50-second links, a database lease so one runs at a time, restarted by any request or the daily cron). No external pinger is needed.
See `docs/` for PRD, architecture, schema, API, workflow, test plan and decisions.
