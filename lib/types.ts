export type Intent = "attending" | "declined" | "unclear" | "opt_out" | "ignore";

export interface Parsed {
  intent: Intent;
  plus_ones: number; // 0..MAX_PLUS_ONES
  dietary: { requirement: string; people: number }[];
  confidence: number; // 0..1
  source: "llm" | "fallback";
  provider?: string; // which LLM produced it (gemini / anthropic)
  has_question?: boolean; // the guest asked something or raised a concern
  question?: string; // short paraphrase of it
  composed?: { text: string; needs_host: boolean }; // the written answer, when one could be written
}

export interface Reply {
  seq: number;
  receivedAt: number; // ms epoch (server clock)
  text: string;
  parsed?: Parsed;
  applied: boolean;
  effect?: string; // human-readable result, for the audit trail
  q?: { text: string; status: "answered" | "needs_host" | "no_email" }; // what became of a question in this reply
}

/**
 * AWAITING   - no clear answer yet (reminders may be sent)
 * CLARIFYING - one clarifying email sent, waiting for a clearer answer
 * YES / NO   - clear answer (latest clear reply wins until the window closes)
 * OPT_OUT    - asked to be left alone (terminal, never emailed again)
 * UNCLEAR_FINAL - still unclear after the clarification (counts as not attending)
 */
export type GuestPhase = "AWAITING" | "CLARIFYING" | "YES" | "NO" | "OPT_OUT" | "UNCLEAR_FINAL";

export interface Guest {
  guest_id: string;
  name: string;
  email: string;
  vip: boolean;
  phase: GuestPhase;
  plusOnes: number;
  dietary: { requirement: string; people: number }[];
  remindersSent: number;
  clarificationsSent: number;
  resolvedAt?: number; // receivedAt of the reply that gave the current clear answer
  resolvedSeq?: number;
  lastReminderAt?: number;
}

export type ReportStatus = "ATTENDING" | "DECLINED" | "WAITLISTED" | "NO_REPLY";

export interface FinalLine {
  guest_id: string;
  status: ReportStatus;
  seats: number;
}

export interface OutboxEntry {
  id: string;
  key: string; // idempotency key
  kind:
    | "invite"
    | "reminder"
    | "clarification"
    | "waitlist"
    | "final"
    | "escalation"
    | "ack"
    | "answer"
    | "upload_error";
  to: string;
  subject: string;
  body: string;
  guest_id?: string;
  createdAt: number;
  status: "queued" | "sending" | "sent" | "logged" | "failed" | "bounced" | "suppressed";
  attempts: number;
  error?: string;
  sentAt?: number;
}

export interface EventConfig {
  event_id: string;
  event_name: string;
  venue_capacity: number;
  host_email: string;
  reminder_gap_minutes: number;
  rsvp_window_minutes: number;
}

export interface FinalSnapshot {
  closedAt: number;
  lines: FinalLine[];
  total: number;
  dietary: Record<string, number>;
  escalated: string[];
}

export interface EventState {
  event: EventConfig;
  guests: Guest[];
  createdAt: number;
  startedAt: number; // first email time
  closeAt: number;
  status: "running" | "closed";
  replies: Record<string, Reply[]>; // by guest_id
  replySeq: number;
  outbox: OutboxEntry[];
  log: { at: number; msg: string }[];
  final?: FinalSnapshot;
  warnings: string[];
  inboundIds?: string[]; // processed inbound message ids (dedup)
  clockOffset?: number; // demo/testing only: simulated time shift in ms
}

export const MAX_PLUS_ONES = 10;
