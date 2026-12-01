import { allocate } from "./allocate";
import { createState, nextDueAt, step } from "./engine";
import { composeAnswer } from "./compose";
import { pollBounces, pollInbox, type Bounce } from "./google";
import { unreachableDomains } from "./dns";
import { deliverOne, getMailSettings, type Transport } from "./mail";
import { parseReply } from "./parseReply";
import { getStore } from "./store";
import * as T from "./templates";
import type { EventState, OutboxEntry } from "./types";
import { validate, type RawInput, type Validation } from "./validate";

const KIND_LABEL: Record<string, string> = { invite: "Invitation", reminder: "Reminder", clarification: "Clarifying question", waitlist: "Waitlist notice", final: "Final headcount", escalation: "VIP alert" };
const evKey = (id: string) => `event:${id.toLowerCase()}`;
const REJECTED_KEY = "global:rejected";
const MAX_REPLIES_PER_GUEST = 20;

let injectedTransport: Transport | undefined;
/** Tests only: replace the live email transport. */
export function setTransport(t: Transport | undefined) {
  injectedTransport = t;
}

export const nowFor = (s: EventState) => Date.now() + (s.clockOffset ?? 0);

export class ServiceError extends Error {
  constructor(public status: number, message: string, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

async function load(id: string) {
  return getStore().get<EventState>(evKey(id));
}

/** Compare-and-swap loop: fn mutates a fresh copy; retried if someone else wrote first. */
async function mutate(id: string, fn: (s: EventState) => void): Promise<EventState> {
  const store = getStore();
  for (let i = 0; i < 12; i++) {
    const cur = await load(id);
    if (!cur) throw new ServiceError(404, `Event ${id} not found`);
    const before = JSON.stringify(cur.data);
    fn(cur.data);
    if (JSON.stringify(cur.data) === before) return cur.data;
    if (await store.put(evKey(id), cur.data, cur.version)) return cur.data;
    await new Promise((r) => setTimeout(r, 5 + Math.random() * 20));
  }
  throw new ServiceError(503, "The event is busy, please retry.");
}

// ------------------------------------------------------------------ delivery

async function deliverQueued(id: string): Promise<void> {
  let claimed: OutboxEntry[] = [];
  const snap = await mutate(id, (s) => {
    claimed = [];
    for (const o of s.outbox) {
      const stuck = o.status === "sending" && Date.now() - (o.sentAt ?? 0) > 60_000;
      if (o.status === "queued" || stuck || (o.status === "failed" && o.attempts < 3)) {
        o.status = "sending";
        o.sentAt = Date.now();
        claimed.push({ ...o });
      }
    }
  });
  if (!claimed.length) return;
  const results: [string, Partial<OutboxEntry>][] = [];
  for (const o of claimed) {
    try {
      results.push([o.id, await deliverOne(snap, o, injectedTransport)]);
    } catch (e: any) {
      results.push([o.id, { status: "failed", error: String(e?.message ?? e).slice(0, 200), attempts: o.attempts + 1 }]);
    }
  }
  await mutate(id, (s) => {
    for (const [oid, r] of results) {
      const o = s.outbox.find((x) => x.id === oid);
      if (o) Object.assign(o, r);
    }
  });
}

// ------------------------------------------------------------------ advance

/** Parse any new replies (outside the lock), then apply replies and time-based work, then deliver. */
export async function advance(id: string): Promise<EventState> {
  const cur = await load(id);
  if (!cur) throw new ServiceError(404, `Event ${id} not found`);
  const todo: { guest_id: string; seq: number; text: string; clar: boolean; name: string }[] = [];
  for (const g of cur.data.guests)
    for (const r of cur.data.replies[g.guest_id] ?? [])
      if (!r.parsed) todo.push({ guest_id: g.guest_id, seq: r.seq, text: r.text, clar: g.phase === "CLARIFYING", name: g.name });
  if (todo.length) {
    const parsed = await Promise.all(
      todo.map((t) => parseReply(t.text, { guestName: t.name, eventName: cur.data.event.event_name, isClarificationReply: t.clar })),
    );
    // Questions: write the answer part (medium temperature) for guests we may actually email.
    if (cur.data.status === "running") {
      const composed = await Promise.all(parsed.map(async (p, i) => {
        const g = cur.data.guests.find((x) => x.guest_id === todo[i].guest_id);
        if (!p.has_question || (p.intent !== "attending" && p.intent !== "unclear") || !g || g.phase === "NO" || g.phase === "OPT_OUT") return null;
        try {
          return await composeAnswer({
            guestName: todo[i].name, eventName: cur.data.event.event_name, deadline: T.fmtTime(cur.data.closeAt),
            intent: p.intent, plusOnes: p.plus_ones, dietary: p.dietary.map((d) => d.requirement),
            question: p.question || todo[i].text.slice(0, 200), guestMessage: todo[i].text,
          });
        } catch { return null; }
      }));
      composed.forEach((c, i) => { if (c) parsed[i].composed = c; });
    }
    await mutate(id, (s) => {
      todo.forEach((t, i) => {
        const r = (s.replies[t.guest_id] ?? []).find((x) => x.seq === t.seq);
        if (r && !r.parsed) r.parsed = parsed[i];
      });
    });
  }
  const s = await mutate(id, (s) => step(s, nowFor(s)));
  await deliverQueued(id);
  return (await load(id))?.data ?? s;
}

// ------------------------------------------------------------------ create

export type CreateResult =
  | { ok: true; event_id: string; guests: number; close_at: string; warnings: string[]; status_url: string }
  | { ok: false; status: number; errors: string[]; host_notified: boolean };

export async function createEvent(raw: RawInput | null, preErrors?: string[]): Promise<CreateResult> {
  // On Vercel, memory is wiped between requests. Starting an event without a database would silently lose it.
  if (process.env.VERCEL && getStore().kind === "memory")
    throw new ServiceError(503, "The database is not connected: DATABASE_URL is missing in the deployment settings, so events cannot be saved.");
  const v: Validation = preErrors?.length ? { ok: false, errors: preErrors } : raw ? validate(raw) : { ok: false, errors: ["No data received."] };
  if (!v.ok) {
    const hostEmail = "hostEmail" in v ? v.hostEmail : undefined;
    const eventId = "eventId" in v ? v.eventId : undefined;
    let notified = false;
    if (hostEmail) notified = await recordRejected(hostEmail, eventId, v.errors);
    return { ok: false, status: 400, errors: v.errors, host_notified: notified };
  }
  const now = Date.now();
  const dw = await domainWarnings([...v.guests.map((g) => g.email), v.event.host_email]);
  const state = createState(v.event, v.guests, now, [...v.warnings, ...dw]);
  // Uploading an event ID that already exists starts a fresh run and replaces the old one (the review step warns first).
  // Otherwise a repeated upload of the same file, for example when re-running a test, would be refused.
  let saved = false;
  for (let i = 0; i < 8 && !saved; i++) {
    const cur = await getStore().get<EventState>(evKey(v.event.event_id));
    saved = await getStore().put(evKey(v.event.event_id), state, cur?.version ?? null);
  }
  if (!saved) throw new ServiceError(503, "The event is busy, please retry.");
  await deliverQueued(v.event.event_id);
  return {
    ok: true,
    event_id: v.event.event_id,
    guests: v.guests.length,
    close_at: new Date(state.closeAt).toISOString(),
    warnings: [...v.warnings, ...dw],
    status_url: `/api/events/${encodeURIComponent(v.event.event_id)}`,
  };
}

/** A bad upload: tell the host (only) what is wrong. Guests are never contacted. */
async function recordRejected(hostEmail: string, eventId: string | undefined, errors: string[]): Promise<boolean> {
  const tpl = T.uploadError(eventId, errors);
  const entry: OutboxEntry = {
    id: `r${Date.now()}`, key: `upload_error:${Date.now()}`, kind: "upload_error", to: hostEmail,
    subject: `[${eventId ?? "NO-EVENT-ID"}] ${tpl.subject}`, body: tpl.body, createdAt: Date.now(), status: "queued", attempts: 0,
  };
  const fake = { event: { host_email: hostEmail }, guests: [], status: "running" } as unknown as EventState;
  Object.assign(entry, await deliverOne(fake, entry, injectedTransport));
  const store = getStore();
  for (let i = 0; i < 5; i++) {
    const cur = await store.get<OutboxEntry[]>(REJECTED_KEY);
    const list = [...(cur?.data ?? []), entry].slice(-50);
    if (await store.put(REJECTED_KEY, list, cur?.version ?? null)) break;
  }
  return entry.status === "sent" || entry.status === "logged";
}

export async function rejectedUploads(): Promise<OutboxEntry[]> {
  return (await getStore().get<OutboxEntry[]>(REJECTED_KEY))?.data ?? [];
}

// ------------------------------------------------------------------ replies

export async function receiveReply(id: string, input: { guest_id?: unknown; email?: unknown; text?: unknown }, messageId?: string) {
  const cur = await load(id);
  if (!cur) throw new ServiceError(404, `Event ${id} not found`);
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (!text) throw new ServiceError(400, "Reply text is required.");
  const gid = typeof input.guest_id === "string" ? input.guest_id.trim().toLowerCase() : "";
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  if (!gid && !email) throw new ServiceError(400, "Provide guest_id or email to say who the reply is from.");
  let matches = cur.data.guests.filter((g) => (gid ? g.guest_id.toLowerCase() === gid : g.email === email));
  if (matches.length === 0) throw new ServiceError(404, "No guest in this event matches that guest_id/email; reply ignored.");
  if (matches.length > 1) throw new ServiceError(400, "That email belongs to more than one guest; please provide guest_id.");
  const guestId = matches[0].guest_id;

  let seq = 0;
  let duplicate = false;
  await mutate(id, (s) => {
    duplicate = false;
    if (messageId) {
      s.inboundIds ??= [];
      if (s.inboundIds.includes(messageId)) { duplicate = true; return; }
      s.inboundIds.push(messageId);
      if (s.inboundIds.length > 5000) s.inboundIds.splice(0, 1000);
    }
    const list = (s.replies[guestId] ??= []);
    if (list.length >= MAX_REPLIES_PER_GUEST) throw new ServiceError(429, "Too many replies from this guest.");
    seq = ++s.replySeq;
    list.push({ seq, receivedAt: nowFor(s), text: text.slice(0, 5000), applied: false });
  });
  if (duplicate) return { accepted: true, duplicate: true, guest_id: guestId, counted: false, interpretation: null, effect: "Duplicate message id; already processed.", guest_status: null, guest_phase: null, event_status: cur.data.status };
  const s = await advance(id);
  const g = s.guests.find((x) => x.guest_id === guestId)!;
  const r = (s.replies[guestId] ?? []).find((x) => x.seq === seq);
  const line = (s.final ?? { lines: allocate(s.guests, s.event.venue_capacity) }).lines.find((l) => l.guest_id === guestId)!;
  return {
    accepted: true,
    duplicate: false,
    guest_id: guestId,
    counted: !!r?.applied && !/closed/.test(r?.effect ?? ""),
    interpretation: r?.parsed ? { intent: r.parsed.intent, plus_ones: r.parsed.plus_ones, dietary: r.parsed.dietary, source: r.parsed.source, provider: r.parsed.provider ?? null, has_question: !!r.parsed.has_question } : null,
    effect: r?.effect ?? null,
    guest_status: line.status,
    guest_phase: g.phase,
    event_status: s.status,
  };
}

// ------------------------------------------------------------------ views

export async function getView(id: string) {
  const s = await advance(id);
  const lines = (s.final ?? { lines: allocate(s.guests, s.event.venue_capacity) }).lines;
  const now = nowFor(s);
  return {
    event: s.event,
    status: s.status,
    final: !!s.final,
    started_at: new Date(s.startedAt).toISOString(),
    close_at: new Date(s.closeAt).toISOString(),
    seconds_remaining: s.status === "running" ? Math.max(0, Math.round((s.closeAt - now) / 1000)) : 0,
    next_due_at: nextDueAt(s) ? new Date(nextDueAt(s)!).toISOString() : null,
    provisional: !s.final,
    total_headcount: s.final ? s.final.total : lines.reduce((a, l) => a + l.seats, 0),
    dietary: s.final?.dietary ?? null,
    warnings: s.warnings,
    simulated_time_offset_minutes: Math.round((s.clockOffset ?? 0) / 60000),
    guests: s.guests.map((g) => {
      const l = lines.find((x) => x.guest_id === g.guest_id)!;
      const reps = s.replies[g.guest_id] ?? [];
      return {
        guest_id: g.guest_id, name: g.name, email: g.email, vip: g.vip, phase: g.phase,
        status: l.status, seats: l.seats, plus_ones: g.plusOnes, dietary: g.dietary,
        reminders_sent: g.remindersSent, clarifications_sent: g.clarificationsSent,
        replies: reps.map((r) => ({ seq: r.seq, at: new Date(r.receivedAt).toISOString(), text: r.text, intent: r.parsed?.intent ?? null, source: r.parsed?.source ?? null, effect: r.effect ?? null, q: r.q ?? null })),
      };
    }),
    outbox_summary: s.outbox.reduce<Record<string, number>>((a, o) => ((a[o.kind] = (a[o.kind] ?? 0) + 1), a), {}),
  };
}

export async function getOutbox(id: string) {
  const s = await advance(id);
  return s.outbox.map((o) => ({
    id: o.id, kind: o.kind, to: o.to, subject: o.subject, body: o.body, guest_id: o.guest_id ?? null,
    status: o.status, error: o.error ?? null, created_at: new Date(o.createdAt).toISOString(),
  }));
}

export async function getLog(id: string) {
  const cur = await load(id);
  if (!cur) throw new ServiceError(404, `Event ${id} not found`);
  return cur.data.log.map((l) => ({ at: new Date(l.at).toISOString(), msg: l.msg }));
}

/** Demo/testing helper: shift this event's clock forward. Gated by ALLOW_TIME_TRAVEL=1 at the route. */
export async function timeTravel(id: string, minutes: number) {
  await mutate(id, (s) => {
    s.clockOffset = (s.clockOffset ?? 0) + minutes * 60_000;
  });
  return advance(id);
}

/** Mark emails that Gmail accepted but the recipient's server then rejected. Never touches emails sent after the bounce. */
export async function applyBounces(bounces: Bounce[]): Promise<number> {
  if (!bounces.length) return 0;
  let marked = 0;
  for (const k of await getStore().keys("event:")) {
    const cur = await getStore().get<EventState>(k);
    if (!cur) continue;
    const hit = cur.data.outbox.some((o) => o.status === "sent" && bounces.some((b) => b.recipient === o.to.toLowerCase() && (o.sentAt ?? 0) <= b.at + 2000));
    if (!hit) continue;
    try {
      await mutate(cur.data.event.event_id, (s) => {
        for (const o of s.outbox) {
          if (o.status !== "sent") continue;
          const b = bounces.find((x) => x.recipient === o.to.toLowerCase() && (o.sentAt ?? 0) <= x.at + 2000);
          if (b) { o.status = "bounced"; o.error = b.reason; marked++; s.log.push({ at: nowFor(s), msg: `Email to ${o.to} bounced: ${b.reason}` }); }
        }
      });
    } catch { /* one event failing must not stop the rest */ }
  }
  return marked;
}

/** Re-send emails that were only recorded because the address was not on the allowlist (after you have allowed it). */
export async function resendRecorded(id: string): Promise<{ requeued: number; sent: number; still_blocked: number }> {
  const ids: string[] = [];
  await mutate(id, (s) => {
    ids.length = 0;
    for (const o of s.outbox) {
      if (o.status === "logged" && (o.error ?? "").startsWith("Live mode")) { o.status = "queued"; o.error = undefined; o.attempts = 0; ids.push(o.id); }
    }
  });
  await deliverQueued(id);
  const s = (await load(id))!.data;
  const mine = s.outbox.filter((o) => ids.includes(o.id));
  return { requeued: ids.length, sent: mine.filter((o) => o.status === "sent").length, still_blocked: mine.filter((o) => o.status === "logged").length };
}

/** If this event ID already exists, say what starting again will replace. */
export async function existingEventWarning(eventId: string): Promise<string[]> {
  const cur = await load(eventId);
  if (!cur) return [];
  const s = cur.data;
  const replies = Object.values(s.replies).flat().length;
  return [`An event with ID ${eventId} already exists (${s.status === "running" ? "still open" : "closed"}, ${s.guests.length} guests, ${replies} repl${replies === 1 ? "y" : "ies"}). Sending will replace it and start over.`];
}

/** Warnings for addresses whose domain does not exist (they will bounce). */
export async function domainWarnings(emails: string[]): Promise<string[]> {
  const bad = await unreachableDomains(emails);
  return bad.map((d) => {
    const n = emails.filter((e) => e.toLowerCase().endsWith("@" + d)).length;
    return `The domain "${d}" does not exist (${n} address${n === 1 ? "" : "es"}). Emails to it will bounce. Check for a typo.`;
  });
}

let lastPoll = 0;
/** Read replies from the connected Gmail inbox (at most every 20 s, and only when live mode is on). */
export async function pollGmailIfDue(force = false): Promise<{ polled: boolean; messages: number; accepted: number; error?: string }> {
  const st = await getMailSettings();
  if (!force && (st.mode !== "live" || st.provider !== "gmail" || Date.now() - lastPoll < 20_000)) return { polled: false, messages: 0, accepted: 0 };
  lastPoll = Date.now();
  try {
    const mails = await pollInbox();
    try { await applyBounces(await pollBounces()); } catch { /* bounce check is best effort */ }
    let accepted = 0;
    for (const m of mails) {
      try {
        const r: any = await processInbound(m);
        if (r.accepted && !r.duplicate) accepted++;
      } catch { /* a bad message must not stop the rest */ }
    }
    return { polled: true, messages: mails.length, accepted };
  } catch (e: any) {
    return { polled: true, messages: 0, accepted: 0, error: String(e?.message ?? e).slice(0, 200) };
  }
}

export async function tickAll() {
  await pollGmailIfDue();
  const keys = await getStore().keys("event:");
  const out: { event_id: string; status: string }[] = [];
  for (const k of keys) {
    const cur = await getStore().get<EventState>(k);
    if (!cur || cur.data.status !== "running") continue;
    try {
      const s = await advance(cur.data.event.event_id);
      out.push({ event_id: s.event.event_id, status: s.status });
    } catch {
      /* one broken event must not stop the others */
    }
  }
  return out;
}

// ------------------------------------------------------------------ inbound email

/** Pull "a@b.com" out of "Name <a@b.com>". */
export function extractAddress(from: string): string {
  const m = from.match(/<([^<>\s]+@[^<>\s]+)>/);
  return (m ? m[1] : from).trim().toLowerCase();
}

/**
 * Inbound email (from a provider webhook or a mailbox poller). The event is
 * found from the [EVENT-ID] prefix of the subject and the guest from the
 * sender address. Anything that does not match is ignored, never guessed.
 * message_id makes processing idempotent.
 */
export async function processInbound(msg: { from?: unknown; subject?: unknown; text?: unknown; message_id?: unknown }) {
  const from = typeof msg.from === "string" ? extractAddress(msg.from) : "";
  const subject = typeof msg.subject === "string" ? msg.subject : "";
  const text = typeof msg.text === "string" ? msg.text : "";
  const mid = typeof msg.message_id === "string" && msg.message_id.trim() ? msg.message_id.trim() : undefined;
  if (!from || !subject) throw new ServiceError(400, "from and subject are required.");
  const m = subject.match(/\[([A-Za-z0-9][A-Za-z0-9_.\-]{0,39})\]/);
  if (!m) return { accepted: false, reason: "Subject has no [EVENT-ID]; not related to an event." };
  const eventId = m[1];
  const cur = await load(eventId);
  if (!cur) return { accepted: false, reason: `No event ${eventId}.` };
  const matches = cur.data.guests.filter((g) => g.email === from);
  if (matches.length === 0) return { accepted: false, reason: "Sender is not a guest of this event." };
  if (matches.length > 1) return { accepted: false, reason: "Sender email is shared by several guests; cannot match safely." };
  // strip quoted history so the guest's own words are interpreted
  const own = text.split(/\n\s*(?:>|On .+wrote:|-{2,} ?Original Message)/i)[0].trim() || text.trim();
  const r = await receiveReply(eventId, { guest_id: matches[0].guest_id, text: own }, mid);
  return { ...r, event_id: eventId };
}

// ------------------------------------------------------------------ listing & report

export async function listEvents() {
  const keys = await getStore().keys("event:");
  const rows = [];
  for (const k of keys) {
    const cur = await getStore().get<EventState>(k);
    if (!cur) continue;
    const s = cur.data;
    const now = nowFor(s);
    const lines = (s.final ?? { lines: allocate(s.guests, s.event.venue_capacity) }).lines;
    const count = (st: string) => lines.filter((l) => l.status === st).length;
    const closed = s.status === "closed";
    const waiting = s.guests.filter((g) => g.phase === "AWAITING" || g.phase === "CLARIFYING");
    const replies = Object.values(s.replies).flat();
    const lastAt = Math.max(s.createdAt, ...s.outbox.map((o) => o.createdAt), ...replies.map((r) => r.receivedAt), ...s.log.map((l) => l.at));
    const headcount = lines.reduce((a, l) => a + l.seats, 0);
    const attending = count("ATTENDING");
    rows.push({
      event_id: s.event.event_id, event_name: s.event.event_name, status: s.status,
      capacity: s.event.venue_capacity, guests: s.guests.length, vips: s.guests.filter((g) => g.vip).length,
      attending_guests: attending, plus_ones: headcount - attending, headcount, waitlisted: count("WAITLISTED"), declined: count("DECLINED"),
      // once the window has closed nobody is "pending": they are NO_REPLY, and silent VIPs are escalations
      pending: closed ? 0 : waiting.length,
      no_reply: closed ? count("NO_REPLY") : 0,
      replied: s.guests.length - waiting.length,
      vip_pending: closed ? 0 : waiting.filter((g) => g.vip).length,
      escalations: s.final?.escalated.length ?? 0,
      failed_emails: s.outbox.filter((o) => o.status === "failed" || o.status === "bounced").length,
      reminders_sent: s.guests.reduce((a, g) => a + g.remindersSent, 0),
      emails: s.outbox.length,
      seconds_remaining: closed ? 0 : Math.max(0, Math.round((s.closeAt - now) / 1000)),
      next_due_at: nextDueAt(s),
      next_action_in: !closed && nextDueAt(s) ? Math.max(0, Math.round((nextDueAt(s)! - now) / 1000)) : null,
      next_is_close: !closed && nextDueAt(s) === s.closeAt,
      close_at: new Date(s.closeAt).toISOString(), created_at: s.createdAt, last_activity_at: lastAt,
    });
  }
  return rows.sort((a, b) => (a.status === b.status ? b.created_at - a.created_at : a.status === "running" ? -1 : 1));
}

/** Everything that is happening across all events: a merged feed and one list of things that need the host. */
export async function activityAcrossEvents(limit = 60) {
  const keys = await getStore().keys("event:");
  const feed: { at: number; event_id: string; event_name: string; msg: string }[] = [];
  const attention: { event_id: string; event_name: string; text: string; kind: "vip_alert" | "vip_waiting" | "failed" | "unsent" | "question" | "warning" }[] = [];
  for (const k of keys) {
    const cur = await getStore().get<EventState>(k);
    if (!cur) continue;
    const s = cur.data;
    for (const l of s.log) feed.push({ at: l.at, event_id: s.event.event_id, event_name: s.event.event_name, msg: l.msg });
    const name = (id: string | undefined) => s.guests.find((g) => g.guest_id === id)?.name ?? id ?? "A guest";
    const base = { event_id: s.event.event_id, event_name: s.event.event_name };
    for (const o of s.outbox.filter((x) => x.kind === "escalation"))
      attention.push({ ...base, kind: "vip_alert", text: `${name(o.guest_id)} (VIP) did not reply before the deadline and is not counted. Your call whether to hold a seat.` });
    if (s.status === "running")
      for (const g of s.guests.filter((x) => x.vip && (x.phase === "AWAITING" || x.phase === "CLARIFYING")))
        attention.push({ ...base, kind: "vip_waiting", text: `${g.name} (VIP) has not replied yet.` });
    for (const o of s.outbox.filter((x) => x.status === "bounced"))
      attention.push({ ...base, kind: "failed", text: `${KIND_LABEL[o.kind] ?? o.kind} to ${o.to} bounced: ${o.error ?? "the address could not be reached"}. Check the address.` });
    const failed = s.outbox.filter((o) => o.status === "failed").length;
    if (failed) attention.push({ ...base, kind: "failed", text: `${failed} email${failed === 1 ? "" : "s"} could not be delivered. Retrying.` });
    const held = s.outbox.filter((o) => o.status === "logged" && (o.error ?? "").startsWith("Live mode")).length;
    if (held) attention.push({ ...base, kind: "unsent", text: `${held} email${held === 1 ? " was" : "s were"} recorded but not sent because the address is not on your allowlist. Add it in Settings, then press "Send held emails" on the event.` });
    if (s.status === "running")
      for (const g of s.guests)
        for (const r of s.replies[g.guest_id] ?? [])
          if (r.q && r.q.status !== "answered")
            attention.push({ ...base, kind: "question", text: `${g.name} asked: “${r.q.text}”. ${r.q.status === "no_email" ? "They have declined, so we did not email them." : "We could not fully answer it."} Please reply to them yourself.` });
    for (const w of s.warnings) attention.push({ ...base, kind: "warning", text: w });
  }
  feed.sort((a, b) => b.at - a.at);
  return { feed: feed.slice(0, limit).map((f) => ({ ...f, at: new Date(f.at).toISOString() })), attention };
}

const csv = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;

/** Detailed guest-level report (CSV), built from the persisted final state. */
export async function detailedReport(id: string): Promise<string> {
  const s = await advance(id);
  if (!s.final) throw new ServiceError(409, "The RSVP window is still open; the final report is not ready yet.");
  const head = ["guest_id", "name", "email", "vip", "status", "party_size", "plus_ones", "dietary", "last_reply"];
  const rows = s.final.lines.map((l) => {
    const g = s.guests.find((x) => x.guest_id === l.guest_id)!;
    const reps = s.replies[g.guest_id] ?? [];
    const diet = g.dietary.map((d) => `${d.requirement} x${d.people}`).join("; ");
    return [g.guest_id, g.name, g.email, g.vip ? "Yes" : "No", l.status, l.seats, l.status === "ATTENDING" ? l.seats - 1 : 0, diet, reps[reps.length - 1]?.text ?? ""];
  });
  return [head, ...rows].map((r) => r.map(csv).join(",")).join("\n") + "\n";
}
