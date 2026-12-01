import type { EventConfig, EventState, Guest, OutboxEntry, Parsed, Reply } from "./types";
import type { ParsedGuest } from "./validate";
import { buildSnapshot } from "./report";
import * as T from "./templates";

export const MAX_REMINDERS = 2;
export const MAX_CLARIFICATIONS = 1;
export const MAX_AUTO_REPLIES = 3; // acknowledgment + answer emails per guest, so a conversation can never run away
const MIN = 60_000;

export const prefix = (e: EventConfig) => `[${e.event_id}]`;

function log(s: EventState, now: number, msg: string) {
  s.log.push({ at: now, msg });
  if (s.log.length > 2000) s.log.splice(0, s.log.length - 2000);
}

/**
 * The single place where an outgoing email is created. It adds the [EVENT_ID]
 * subject prefix, enforces the recipient rule (guests of this event + this
 * event's host only, so the caterer can never be contacted), refuses to email
 * declined / opted-out guests, and is idempotent per key.
 */
function queue(
  s: EventState,
  now: number,
  kind: OutboxEntry["kind"],
  key: string,
  to: string,
  tpl: { subject: string; body: string },
  guest?: Guest,
): boolean {
  if (s.outbox.some((o) => o.key === key)) return false;
  const allowed = to === s.event.host_email || s.guests.some((g) => g.email === to);
  if (!allowed) {
    log(s, now, `BLOCKED email to ${to}: not a guest or the host of this event`);
    return false;
  }
  if (guest && (kind === "reminder" || kind === "clarification" || kind === "ack" || kind === "answer") && (guest.phase === "NO" || guest.phase === "OPT_OUT")) {
    log(s, now, `Suppressed ${kind} to ${guest.guest_id}: guest has declined or opted out`);
    return false;
  }
  if (kind !== "invite") log(s, now, `Email queued: ${kind} -> ${guest ? guest.guest_id : "host"}`);
  s.outbox.push({
    id: `${s.outbox.length + 1}`,
    key,
    kind,
    to,
    subject: `${prefix(s.event)} ${tpl.subject}`,
    body: tpl.body,
    guest_id: guest?.guest_id,
    createdAt: now,
    status: "queued",
    attempts: 0,
  });
  return true;
}

export function createState(event: EventConfig, parsed: ParsedGuest[], now: number, warnings: string[] = []): EventState {
  const guests: Guest[] = parsed.map((g) => ({
    ...g,
    phase: "AWAITING",
    plusOnes: 0,
    dietary: [],
    remindersSent: 0,
    clarificationsSent: 0,
  }));
  const closeAt = now + event.rsvp_window_minutes * MIN;
  const s: EventState = {
    event, guests, createdAt: now, startedAt: now, closeAt, status: "running",
    replies: {}, replySeq: 0, outbox: [], log: [], warnings,
  };
  log(s, now, `Event ${event.event_id} started with ${guests.length} guests; window closes at ${T.fmtTime(closeAt)}`);
  for (const g of guests) queue(s, now, "invite", `invite:${g.guest_id}`, g.email, T.invite(event, g, closeAt), g);
  return s;
}

function applyOne(s: EventState, g: Guest, r: Reply, now: number): string {
  const seq = r.seq, receivedAt = r.receivedAt, p = r.parsed!;
  if (s.status === "closed" || receivedAt >= s.closeAt) return "Received after the RSVP window closed; not counted.";
  if (g.phase === "OPT_OUT") return "Ignored: guest has opted out.";

  // Questions: a written answer, when we could write one. Never to someone who declined or opted out
  // (the brief: they are never emailed again); those go to the host instead.
  const asked = p.has_question === true;
  const answerText = p.composed?.text;
  const answered = !!answerText && p.composed?.needs_host === false;
  const autoSent = () => s.outbox.filter((o) => o.guest_id === g.guest_id && (o.kind === "ack" || o.kind === "answer")).length;
  const note = (status: "answered" | "needs_host" | "no_email") => { if (asked) r.q = { text: p.question ?? "", status }; };
  const reply = (kind: "ack" | "answer", tpl: { subject: string; body: string }) => {
    if (autoSent() >= MAX_AUTO_REPLIES) { note("needs_host"); return false; }
    queue(s, now, kind, `${kind}:${g.guest_id}:${seq}`, g.email, tpl, g);
    note(answered ? "answered" : "needs_host");
    return true;
  };

  switch (p.intent) {
    case "ignore":
      return "Ignored: automatic reply, empty or unrelated message.";
    case "opt_out":
      g.phase = "OPT_OUT"; g.plusOnes = 0; g.dietary = [];
      return "Guest asked to be left alone: counted as not attending, will never be emailed again.";
    case "declined":
      g.phase = "NO"; g.plusOnes = 0; g.dietary = []; g.resolvedAt = receivedAt; g.resolvedSeq = seq;
      note("no_email");
      return asked ? "Declined. Will not be emailed again; their question is waiting for you." : "Declined. Will not be emailed again.";
    case "attending": {
      g.phase = "YES"; g.plusOnes = p.plus_ones; g.dietary = p.dietary; g.resolvedAt = receivedAt; g.resolvedSeq = seq;
      const diet = p.dietary.map((d) => d.requirement);
      reply("ack", T.ack(s.event, g, p.plus_ones, diet, s.closeAt, answerText));
      const what = p.plus_ones === 0 ? "Attending on their own." : `Attending, bringing ${p.plus_ones === 1 ? "one person" : p.plus_ones + " people"}.`;
      return what + (asked ? (answered ? " Acknowledged, and their question answered." : " Acknowledged; their question is waiting for you.") : " Acknowledged.");
    }
    case "unclear": {
      if (g.phase === "YES") {
        if (asked) { if (answerText) reply("answer", T.answer(s.event, g, answerText)); else note("needs_host"); }
        return asked ? (answerText ? "Their earlier answer stands. Their question was answered." : "Their earlier answer stands. Their question is waiting for you.") : "Unclear follow-up ignored; their earlier clear answer stands.";
      }
      if (g.phase === "NO") { note("no_email"); return "Unclear follow-up ignored; their earlier clear answer stands."; }
      if (g.phase === "UNCLEAR_FINAL") {
        if (asked) { if (answerText) reply("answer", T.answer(s.event, g, answerText)); else note("needs_host"); }
        return "Still unclear; already counted as not attending.";
      }
      if (g.phase === "CLARIFYING" || g.clarificationsSent >= MAX_CLARIFICATIONS) {
        g.phase = "UNCLEAR_FINAL";
        if (asked) { if (answerText) reply("answer", T.answer(s.event, g, answerText)); else note("needs_host"); }
        return "Still unclear after the clarifying email: counted as not attending.";
      }
      g.phase = "CLARIFYING";
      g.clarificationsSent += 1;
      queue(s, now, "clarification", `clarify:${g.guest_id}:${g.clarificationsSent}`, g.email, T.clarification(s.event, g, s.closeAt, answerText), g);
      note(answered ? "answered" : "needs_host");
      return "Unclear reply: one clarifying email sent.";
    }
  }
}

/** Apply every parsed-but-unapplied reply, in the order they were received. */
export function applyReplies(s: EventState, now: number): void {
  const pending: { g: Guest; r: EventState["replies"][string][number] }[] = [];
  for (const g of s.guests) for (const r of s.replies[g.guest_id] ?? []) if (!r.applied && r.parsed) pending.push({ g, r });
  pending.sort((a, b) => a.r.receivedAt - b.r.receivedAt || a.r.seq - b.r.seq);
  for (const { g, r } of pending) {
    r.effect = applyOne(s, g, r, now);
    r.applied = true;
    log(s, now, `Reply from ${g.guest_id} (${r.parsed!.source}, ${r.parsed!.intent}): ${r.effect}`);
  }
}

export function close(s: EventState, now: number): void {
  if (s.status === "closed") return;
  const snap = buildSnapshot(s.guests, s.event.venue_capacity, now);
  s.final = snap;
  s.status = "closed";
  log(s, now, `Window closed. Total headcount ${snap.total}.`);
  const byId = new Map(s.guests.map((g) => [g.guest_id, g]));
  // The host hears about silent VIPs straight away, before the report.
  for (const id of snap.escalated) {
    const g = byId.get(id)!;
    log(s, now, `Escalation for VIP ${id} (${g.name}): no clear reply by the deadline, not counted in the headcount; host alerted`);
    queue(s, now, "escalation", `escalation:${id}`, s.event.host_email, T.escalation(s.event, g, s.closeAt), g);
  }
  queue(s, now, "final", "final", s.event.host_email, T.finalReport(s.event, snap));
  for (const l of snap.lines) {
    if (l.status === "WAITLISTED") {
      const g = byId.get(l.guest_id)!;
      log(s, now, `Waitlisted ${g.guest_id} (${g.name}${g.vip ? ", VIP" : ""}): party of ${1 + g.plusOnes} did not fit, only ${s.event.venue_capacity - snap.total} of ${s.event.venue_capacity} seat(s) were left after VIPs and earlier replies; the party is never split`);
      queue(s, now, "waitlist", `waitlist:${l.guest_id}`, g.email, T.waitlist(s.event, g), g);
    }
  }
}

export function tick(s: EventState, now: number): void {
  if (s.status !== "running") return;
  if (now >= s.closeAt) return close(s, now);
  const gap = s.event.reminder_gap_minutes * MIN;
  for (const g of s.guests) {
    if (g.phase !== "AWAITING" || g.remindersSent >= MAX_REMINDERS) continue;
    const due = Math.max(s.startedAt + (g.remindersSent + 1) * gap, (g.lastReminderAt ?? 0) + gap);
    if (now >= due && due < s.closeAt) {
      g.remindersSent += 1;
      log(s, now, `Reminder ${g.remindersSent} of ${MAX_REMINDERS} due for ${g.guest_id}: no reply ${s.event.reminder_gap_minutes * g.remindersSent}+ min after the invitation`);
      g.lastReminderAt = now;
      queue(s, now, "reminder", `reminder:${g.guest_id}:${g.remindersSent}`, g.email, T.reminder(s.event, g, g.remindersSent, s.closeAt), g);
    }
  }
}

/** Apply replies, then do whatever time says is due. Pure and synchronous. */
export function step(s: EventState, now: number): void {
  applyReplies(s, now);
  tick(s, now);
}

/** Next moment something time-based is due (for external schedulers). */
export function nextDueAt(s: EventState): number | null {
  if (s.status !== "running") return null;
  let next = s.closeAt;
  const gap = s.event.reminder_gap_minutes * MIN;
  for (const g of s.guests) {
    if (g.phase !== "AWAITING" || g.remindersSent >= MAX_REMINDERS) continue;
    const due = Math.max(s.startedAt + (g.remindersSent + 1) * gap, (g.lastReminderAt ?? 0) + gap);
    if (due < s.closeAt) next = Math.min(next, due);
  }
  return next;
}
