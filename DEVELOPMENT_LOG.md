# Development log

## Completed
- Project scaffold (Next 15, TS 5.9, vitest). Pinned TypeScript 5 because Next 15 rejects TypeScript 7.
- Validation (strict meaning, forgiving format), engine/state machine, allocation, report, templates, stores (memory/file/Postgres), mail (log/live), service layer with compare-and-swap.
- API (events, replies, inbound webhook, outbox, log, report, tick, advance, health) and UI (dashboard, validate-then-confirm upload, event tabs, reply simulator, report download).
- 96 automated tests, all passing; production build passes; manual browser + curl verification against the real template.

## Bugs found and fixed during testing
- "We are three people" read as 3 plus-ones (fixed in parser).
- Dietary parser dropped "vegetarian" when "vegan" also appeared; "two vegan" counted as one; `veg` matched inside `vegan` (all fixed, with eval cases).
- Env: preview tool first launched an unrelated project's server from the parent folder; stopped it and added a `bb-dev` entry to the parent folder's `.claude/launch.json`.

## Decisions
See `docs/PRD.md` (13 decisions, 5 flagged as needing approval).

## Blockers / pending
- No Postgres URL, Anthropic key, Resend key or inbound mailbox credentials: Postgres, real LLM and live email are untested.
- Not deployed. Live email is disabled (`MAIL_MODE=log`).

## Later work
- Gmail connected by the owner; real emails sent and delivered to two test recipients; a wrong-domain typo bounced, which led to bounce detection, a domain warning and a "send held emails" action.
- Dashboard rebuilt as a multi-event overview plus a per-event workspace; typed event entry as an alternative to Excel.
- Acknowledgment emails and AI-written answers to guest questions (never to declined/opted-out guests).
- Gemini model default moved off the retired gemini-2.5-flash; answer cap raised so thinking models are not cut off.
- Open: real Postgres (emulator only), deployment, Gmail in production (needs auth + hosted OAuth redirect), a background scheduler on Vercel, policy approvals in docs/PRD.md.
- Deployed to Vercel (project `basilbrass`, domain basilbrass-three.vercel.app) with Neon Postgres via the Vercel integration, Gemini key and settings as environment variables; the production domain is public.
- Found live: a repeated upload of the same event ID was refused (now starts a fresh run), and reminders were skipped when nobody called the app during the window (fixed with the background tick). Both re-verified on the live site.
