import ExcelJS from "exceljs";
import { MemoryStore, setStore, getStore } from "@/lib/store";
import { createEvent, getOutbox, receiveReply, setTransport } from "@/lib/service";
import { rawFromJson } from "@/lib/validate";
import type { EventState, OutboxEntry } from "@/lib/types";

export const EV = {
  event_id: "EV-01", event_name: "Annual Client Dinner", venue_capacity: 60,
  host_email: "host@example.com", reminder_gap_minutes: 15, rsvp_window_minutes: 45,
};
export const guest = (n: number, over: Record<string, string> = {}) => {
  const id = `G${String(n).padStart(3, "0")}`;
  return { guest_id: id, name: `Guest ${n}`, email: `guest${n}@example.com`, vip: "No", ...over };
};
export const guests = (n: number, vips: number[] = []) =>
  Array.from({ length: n }, (_, i) => guest(i + 1, vips.includes(i + 1) ? { vip: "Yes" } : {}));

export function freshStore() {
  setStore(new MemoryStore());
  setTransport(undefined);
  delete process.env.ANTHROPIC_API_KEY; // tests use the deterministic keyword parser
  delete process.env.GEMINI_API_KEY;
  delete process.env.LLM_PROVIDER;
  process.env.MAIL_MODE = "log";
  process.env.DNS_CHECK = "0"; // no real DNS lookups in tests (dns.test.ts enables it with a stub)
}

export async function start(event: Record<string, unknown> = EV, gs: Record<string, unknown>[] = guests(4)) {
  const r = await createEvent(rawFromJson({ event, guests: gs }));
  if (!r.ok) throw new Error("start failed: " + r.errors.join("; "));
  return r;
}

export async function state(id = "EV-01"): Promise<EventState> {
  return (await getStore().get<EventState>(`event:${id.toLowerCase()}`))!.data;
}
export const say = (g: string, text: string, id = "EV-01") => receiveReply(id, { guest_id: g, text });
export const outbox = async (id = "EV-01"): Promise<OutboxEntry[]> => (await state(id)).outbox;
export const ofKind = async (kind: string, id = "EV-01") => (await outbox(id)).filter((o) => o.kind === kind);
export const finalLines = async (id = "EV-01") => {
  const f = (await ofKind("final", id))[0];
  return f ? f.body.split("\n").filter((l) => /^G\d+ \| /.test(l)) : [];
};
export { getOutbox };

export async function makeXlsx(opts: {
  guestsRows?: (string | number | null)[][] | null; // includes header row; null => omit sheet
  eventRows?: (string | number | null)[][] | null;
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const G = opts.guestsRows === undefined
    ? [["guest_id", "name", "email", "vip"], ["G001", "Neha Joshi", "neha.joshi@example.com", "Yes"]] : opts.guestsRows;
  const E = opts.eventRows === undefined
    ? [["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"],
       ["EV-01", "Annual Client Dinner", 60, "host@example.com", 15, 45]] : opts.eventRows;
  if (G) { const ws = wb.addWorksheet("Guests"); G.forEach((r) => ws.addRow(r)); }
  if (E) { const ws = wb.addWorksheet("Event"); E.forEach((r) => ws.addRow(r)); }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
