import ExcelJS from "exceljs";
import type { EventConfig } from "./types";

export type RawRow = { row: number; cells: Record<string, string> };
export interface RawInput {
  guests?: RawRow[]; // undefined => sheet missing
  event?: RawRow[]; // undefined => sheet missing
  guestHeaders?: string[];
  eventHeaders?: string[];
}

export interface ParsedGuest {
  guest_id: string;
  name: string;
  email: string;
  vip: boolean;
}

export type Validation =
  | { ok: true; event: EventConfig; guests: ParsedGuest[]; warnings: string[] }
  | { ok: false; errors: string[]; hostEmail?: string; eventId?: string };

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/;
export const MAX_GUESTS = 500;
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

export const isValidEmail = (s: string) => EMAIL_RE.test(s) && s.length <= 254;

const normHeader = (h: string) => h.trim().toLowerCase().replace(/[\s\-]+/g, "_");

/** Strip control chars/newlines so a value can never inject mail headers. */
export function clean(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("result" in o) return cellText(o.result); // formula
    if ("text" in o) return cellText(o.text); // hyperlink
    if (Array.isArray(o.richText)) return o.richText.map((r: any) => r.text ?? "").join("");
    if ("error" in o) return "";
  }
  return String(v);
}

function sheetToRows(ws: ExcelJS.Worksheet): { headers: string[]; rows: RawRow[] } {
  const headerRow = ws.getRow(1);
  const headers: string[] = [];
  headerRow.eachCell({ includeEmpty: true }, (c, col) => {
    headers[col] = normHeader(cellText(c.value));
  });
  const rows: RawRow[] = [];
  ws.eachRow({ includeEmpty: false }, (r, n) => {
    if (n === 1) return;
    const cells: Record<string, string> = {};
    let any = false;
    for (let c = 1; c < headers.length; c++) {
      const h = headers[c];
      if (!h) continue;
      const t = cellText(r.getCell(c).value).trim();
      cells[h] = t;
      if (t) any = true;
    }
    if (any) rows.push({ row: n, cells });
  });
  return { headers: headers.filter(Boolean), rows };
}

/** Read an .xlsx buffer into raw rows. Never throws: returns an error list instead. */
export async function readWorkbook(buf: Buffer): Promise<{ raw?: RawInput; errors?: string[] }> {
  if (buf.length === 0) return { errors: ["The uploaded file is empty."] };
  if (buf.length > MAX_FILE_BYTES) return { errors: ["The file is too large (limit 2 MB)."] };
  // .xlsx files are zip archives and start with "PK"
  if (!(buf[0] === 0x50 && buf[1] === 0x4b)) {
    return { errors: ["The file is not a valid .xlsx workbook. Please upload the Excel template (.xlsx)."] };
  }
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as any);
  } catch {
    return { errors: ["The file could not be read as an Excel workbook (it may be corrupt or password-protected)."] };
  }
  const find = (name: string) =>
    wb.worksheets.find((w) => w.name.trim().toLowerCase() === name && w.state !== "veryHidden");
  const gs = find("guests");
  const es = find("event");
  const raw: RawInput = {};
  if (gs) {
    const r = sheetToRows(gs);
    raw.guests = r.rows;
    raw.guestHeaders = r.headers;
  }
  if (es) {
    const r = sheetToRows(es);
    raw.event = r.rows;
    raw.eventHeaders = r.headers;
  }
  return { raw };
}

/** Convert a JSON body ({event:{...}, guests:[...]}) into the same raw structure. */
export function rawFromJson(body: any): RawInput | null {
  if (!body || typeof body !== "object") return null;
  const toRow = (o: any, i: number): RawRow => {
    const cells: Record<string, string> = {};
    for (const [k, v] of Object.entries(o ?? {})) cells[normHeader(k)] = v === null || v === undefined ? "" : String(v).trim();
    return { row: i + 2, cells };
  };
  const raw: RawInput = {};
  if (Array.isArray(body.guests)) {
    raw.guests = body.guests.map(toRow);
    raw.guestHeaders = Object.keys(body.guests[0] ?? {}).map(normHeader);
  }
  if (body.event && typeof body.event === "object") {
    const rows = Array.isArray(body.event) ? body.event : [body.event];
    raw.event = rows.map(toRow);
    raw.eventHeaders = Object.keys(rows[0] ?? {}).map(normHeader);
  }
  return raw;
}

const YES = new Set(["yes", "y", "true", "1", "vip"]);
const NO = new Set(["no", "n", "false", "0", ""]);

export function validate(raw: RawInput): Validation {
  const errors: string[] = [];
  const warnings: string[] = [];
  let hostEmail: string | undefined;
  let eventId: string | undefined;

  // ---- Event sheet ----
  let event: EventConfig | undefined;
  if (raw.event === undefined) {
    errors.push('Missing sheet: "Event". The workbook needs a sheet named "Event" with one row of event details.');
  } else if (raw.event.length === 0) {
    errors.push('The "Event" sheet is empty. It needs one row with the event details.');
  } else {
    if (raw.event.length > 1)
      errors.push(`The "Event" sheet has ${raw.event.length} rows; it must have exactly one row.`);
    const c = raw.event[0].cells;
    const need = ["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"];
    const missingCols = need.filter((h) => !(raw.eventHeaders ?? []).includes(h));
    if (missingCols.length) errors.push(`Event sheet is missing column(s): ${missingCols.join(", ")}.`);

    const event_id = clean(c.event_id ?? "");
    if (!event_id) errors.push("Event sheet: event_id is missing.");
    else if (!/^[A-Za-z0-9][A-Za-z0-9_.\-]{0,39}$/.test(event_id))
      errors.push(`Event sheet: event_id "${event_id}" may only contain letters, digits, "-", "_" and "." (max 40 chars).`);
    else eventId = event_id;

    const host = clean(c.host_email ?? "").toLowerCase();
    if (!host) errors.push("Event sheet: host_email is missing, so there is nobody to report to.");
    else if (!isValidEmail(host)) errors.push(`Event sheet: host_email "${host}" is not a valid email address.`);
    else hostEmail = host;

    const capRaw = (c.venue_capacity ?? "").replace(/,/g, "");
    const cap = Number(capRaw);
    if (capRaw === "") errors.push("Event sheet: venue_capacity is missing.");
    else if (!Number.isFinite(cap) || !Number.isInteger(cap) || cap < 1)
      errors.push(`Event sheet: venue_capacity "${c.venue_capacity}" must be a whole number of at least 1.`);

    const num = (key: string) => {
      const s = c[key] ?? "";
      if (s === "") {
        errors.push(`Event sheet: ${key} is missing.`);
        return NaN;
      }
      const n = Number(s);
      if (!Number.isFinite(n) || n <= 0) {
        errors.push(`Event sheet: ${key} "${s}" must be a number greater than 0.`);
        return NaN;
      }
      return n;
    };
    const gap = num("reminder_gap_minutes");
    const win = num("rsvp_window_minutes");
    if (Number.isFinite(gap) && Number.isFinite(win)) {
      if (gap >= win) warnings.push("reminder_gap_minutes is not smaller than rsvp_window_minutes, so no reminders will be sent.");
      if (win > 120) warnings.push("rsvp_window_minutes is over 120: the owner expects the headcount within two hours of the upload.");
    }
    const name = clean(c.event_name ?? "");
    if (!name) errors.push("Event sheet: event_name is missing.");

    if (name && eventId && hostEmail && Number.isInteger(cap) && cap >= 1 && Number.isFinite(gap) && Number.isFinite(win)) {
      event = {
        event_id: eventId,
        event_name: name,
        venue_capacity: cap,
        host_email: hostEmail,
        reminder_gap_minutes: gap,
        rsvp_window_minutes: win,
      };
    }
  }

  // ---- Guests sheet ----
  const guests: ParsedGuest[] = [];
  if (raw.guests === undefined) {
    errors.push('Missing sheet: "Guests". The workbook needs a sheet named "Guests" listing the guests.');
  } else if (raw.guests.length === 0) {
    errors.push('The "Guests" sheet has no guests. Add at least one guest.');
  } else {
    const needG = ["guest_id", "name", "email"];
    const missingG = needG.filter((h) => !(raw.guestHeaders ?? []).includes(h));
    if (missingG.length) errors.push(`Guests sheet is missing column(s): ${missingG.join(", ")}.`);
    if (!(raw.guestHeaders ?? []).includes("vip")) warnings.push('Guests sheet has no "vip" column; all guests are treated as non-VIP.');
    if (raw.guests.length > MAX_GUESTS) errors.push(`Too many guests (${raw.guests.length}); the limit is ${MAX_GUESTS}.`);
    else if (!missingG.length) {
      const seenIds = new Map<string, number>();
      const seenEmails = new Map<string, string>();
      for (const r of raw.guests) {
        const id = clean(r.cells.guest_id ?? "");
        const name = clean(r.cells.name ?? "");
        const email = clean(r.cells.email ?? "").toLowerCase();
        const vipRaw = clean(r.cells.vip ?? "").toLowerCase();
        let bad = false;
        if (!id) { errors.push(`Guests row ${r.row}: guest_id is missing.`); bad = true; }
        else if (seenIds.has(id.toLowerCase())) {
          errors.push(`Guests row ${r.row}: guest_id "${id}" is duplicated (first used on row ${seenIds.get(id.toLowerCase())}).`);
          bad = true;
        } else seenIds.set(id.toLowerCase(), r.row);
        if (!email) { errors.push(`Guests row ${r.row}${id ? ` (${id})` : ""}: email is missing.`); bad = true; }
        else if (!isValidEmail(email)) { errors.push(`Guests row ${r.row}${id ? ` (${id})` : ""}: email "${email}" is not valid.`); bad = true; }
        if (!name) { errors.push(`Guests row ${r.row}${id ? ` (${id})` : ""}: name is missing.`); bad = true; }
        let vip = false;
        if (YES.has(vipRaw)) vip = true;
        else if (!NO.has(vipRaw)) { errors.push(`Guests row ${r.row}${id ? ` (${id})` : ""}: vip "${r.cells.vip}" should be Yes or No.`); bad = true; }
        if (!bad) {
          if (seenEmails.has(email)) warnings.push(`Guests ${seenEmails.get(email)} and ${id} share the email ${email}; replies must quote the guest_id to be matched.`);
          seenEmails.set(email, id);
          guests.push({ guest_id: id, name, email, vip });
        }
      }
    }
  }

  if (errors.length || !event) {
    return { ok: false, errors: errors.length ? errors : ["The file could not be understood."], hostEmail, eventId };
  }
  return { ok: true, event, guests, warnings };
}
