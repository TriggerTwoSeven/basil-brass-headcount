# Roadmap
1. Done: engine, validation, API, UI, tests, docs.
2. Next (needs you): approve policy decisions in PRD; provide Postgres URL, Anthropic key, Resend key + verified sender; deploy to Vercel and run the evaluation set against Claude.
3. Then: inbound mailbox poller (Gmail API or Microsoft Graph) once the provider and OAuth credentials are chosen; Playwright E2E; auth/roles if used beyond the assessment; host override of a guest's status; retention/deletion of guest data.
