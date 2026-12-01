# Test plan and results

Run `npm test` (vitest, 96 tests, deterministic keyword parser, in-memory/file stores, injected mail transport).

| Master-prompt scenario | Test file |
|---|---|
| 1-8 workbook validation (incl. the real template) | `validation.test.ts` |
| 9 invitation once; 10-14 accept/decline/plus-ones/diet; 15-17 maybe/unclear/do-not-contact | `flow.test.ts` |
| 18-21 reminders (gap, max 2, none after decline/opt-out) | `flow.test.ts` |
| 22-25 VIP priority, reply order, capacity property test (500 random cases), waitlist | `allocate.test.ts`, `flow.test.ts` |
| 26-29 silent VIP, escalation, close, exact final format | `flow.test.ts` |
| 30 duplicate webhook; 31 duplicate/concurrent jobs; 32 provider outage; 33 restart; 36 last-seat race | `reliability.test.ts` |
| 34 late reply; 35 contradictory reply | `flow.test.ts` |
| Reply interpretation evaluation set (27 cases incl. Hinglish, injection) + LLM output validation | `parse.test.ts`, `eval-replies.ts` |

Mutation checks done manually: removing compare-and-swap, and removing the never-email-declined guard, each make several of these tests fail.

## Not covered
- Real LLM accuracy (no API key): run the evaluation set against Claude before relying on it.
- Postgres store and Resend sending against real services.
- Browser E2E automation (Playwright); the UI was verified manually in the in-app browser only.
- Load testing.

## Update
148 tests in 10 files: added Gmail OAuth/sending/allowlist/bounces/inbox (`google.test.ts`), acknowledgments and AI answers with guardrails (`answers.test.ts`), domain check (`dns.test.ts`), Postgres store against an in-memory emulator (`pgstore.test.ts`, SQL and compare-and-swap only; **not** a real Postgres).
Live manual checks done: Gemini reading and answering replies; real Gmail send to the owner; delivery and bounce confirmed in the Gmail Sent folder and inbox.
