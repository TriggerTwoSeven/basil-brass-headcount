import { gmailTransport, googleStatus } from "./google";
import { getStore } from "./store";
import type { EventState, OutboxEntry } from "./types";

/**
 * Delivery. MAIL_MODE=log (default) records emails in the outbox only.
 * MAIL_MODE=live sends through Resend, but only to addresses allowed by
 * MAIL_ALLOWLIST (comma-separated emails or @domains), so test data can never
 * email real strangers. Reserved domains (example.com, .test ...) are never sent.
 */
export interface Transport {
  send(e: { to: string; subject: string; body: string }): Promise<void>;
}

const RESERVED = /(^|\.)(example\.(com|org|net)|test|invalid|localhost)$/i;

export interface MailSettings {
  mode: "log" | "live";
  allowlist: string[]; // emails or @domains that live mode may email (the connected Gmail address is always allowed)
  provider: "gmail" | "resend" | null;
  self: string | null; // connected Gmail address
}
const SETTINGS_KEY = "global:settings";

/** Runtime settings (saved from the app) win over environment defaults. Default is log-only. */
export async function getMailSettings(): Promise<MailSettings> {
  const saved = (await getStore().get<{ mode: "log" | "live"; allowlist: string[] }>(SETTINGS_KEY))?.data;
  const envList = (process.env.MAIL_ALLOWLIST ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  const g = await googleStatus();
  const provider = process.env.MAIL_PROVIDER === "resend" ? "resend" : g.connected ? "gmail" : process.env.RESEND_API_KEY ? "resend" : null;
  return {
    mode: saved?.mode ?? (process.env.MAIL_MODE === "live" ? "live" : "log"),
    allowlist: saved ? saved.allowlist : envList,
    provider,
    self: g.connected ? g.email : null,
  };
}
export async function saveMailSettings(mode: "log" | "live", allowlist: string[]) {
  const store = getStore();
  for (let i = 0; i < 5; i++) {
    const cur = await store.get(SETTINGS_KEY);
    if (await store.put(SETTINGS_KEY, { mode, allowlist }, cur?.version ?? null)) return;
  }
}

function allowed(st: MailSettings, to: string): boolean {
  const addr = to.toLowerCase();
  if (st.self && addr === st.self.toLowerCase()) return true;
  return st.allowlist.some((a) => (a.startsWith("@") ? addr.endsWith(a) : addr === a));
}

export class ResendTransport implements Transport {
  async send(e: { to: string; subject: string; body: string }) {
    const key = process.env.RESEND_API_KEY;
    if (!key) throw new Error("RESEND_API_KEY is not set");
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ from: process.env.MAIL_FROM ?? "Basil & Brass <onboarding@resend.dev>", to: [e.to], subject: e.subject, text: e.body }),
    });
    if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}

/** Should this queued entry still go out right now? Re-checked at send time. */
export function suppressionReason(s: EventState, o: OutboxEntry): string | null {
  const g = o.guest_id ? s.guests.find((x) => x.guest_id === o.guest_id) : undefined;
  if (o.kind === "ack" || o.kind === "answer") {
    if (g && (g.phase === "NO" || g.phase === "OPT_OUT")) return "guest declined or opted out";
  }
  if (o.kind === "reminder" || o.kind === "clarification") {
    if (s.status === "closed") return "window already closed";
    if (g && (g.phase === "NO" || g.phase === "OPT_OUT")) return "guest declined or opted out";
    if (o.kind === "reminder" && g && g.phase !== "AWAITING") return "guest has replied";
  }
  const ok = o.to === s.event.host_email || s.guests.some((x) => x.email === o.to);
  if (!ok) return "recipient is not a guest or the host of this event";
  return null;
}

/**
 * Decide the fate of one entry. Pure apart from the transport call.
 * Returns the entry's new status fields.
 */
export async function deliverOne(
  s: EventState,
  o: OutboxEntry,
  transport?: Transport, // tests inject one
): Promise<Partial<OutboxEntry>> {
  const why = suppressionReason(s, o);
  if (why) return { status: "suppressed", error: why };
  const st = await getMailSettings();
  if (st.mode === "log") return { status: "logged", sentAt: Date.now() };
  if (RESERVED.test(o.to.split("@")[1] ?? ""))
    return { status: "logged", error: "Test address (example.com and similar): recorded only, never emailed.", sentAt: Date.now() };
  if (!allowed(st, o.to))
    return { status: "logged", error: "Live mode: this address is not on your allowlist, so it was recorded but not sent.", sentAt: Date.now() };
  const t: Transport | null = transport ?? (st.provider === "gmail" ? gmailTransport : st.provider === "resend" ? new ResendTransport() : null);
  if (!t) return { status: "failed", error: "Live mode is on but no email account is connected.", attempts: o.attempts + 1 };
  try {
    await t.send({ to: o.to, subject: o.subject, body: o.body });
    return { status: "sent", sentAt: Date.now() };
  } catch (e: any) {
    return { status: "failed", error: String(e?.message ?? e).slice(0, 300), attempts: o.attempts + 1 };
  }
}
