# Data model

Physical: table `kv(key text pk, version int, data jsonb, updated_at)`. Keys: `event:<event_id lower-case>` (one document per event) and `global:rejected` (rejected-upload log). `version` powers compare-and-swap.

Logical model inside an event document (`lib/types.ts` is authoritative):
- **event**: event_id (unique), event_name, venue_capacity, host_email, reminder_gap_minutes, rsvp_window_minutes
- **guests[]**: guest_id (unique per event), name, email, vip, phase, plusOnes, dietary[{requirement, people}], remindersSent, clarificationsSent, resolvedAt/resolvedSeq (reply ordering), lastReminderAt
- **replies{guest_id}[]**: seq, receivedAt, original text, parsed {intent, plus_ones, dietary, confidence, source}, applied, effect (the audit reason)
- **outbox[]**: id, idempotency key, kind, to, subject, body, status (queued/sending/sent/logged/failed/suppressed), attempts, error
- **final**: closedAt, per-guest lines, total, dietary counts, escalated VIPs (immutable once set)
- **log[]**: timestamped decisions (who was invited, replies, transitions, escalations)
- **inboundIds[]**: processed inbound message ids

Relationships: event 1-N guests; guest 1-N replies; event 1-N outbox entries (each optionally tied to a guest); event 0-1 final.
Not implemented as separate tables: Users, Waitlist Records, VIP Escalations, Event Reports (represented by `final` and outbox entries of kind `escalation`/`waitlist`/`final`).
