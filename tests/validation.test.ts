import fs from "fs";
import path from "path";
import { beforeEach, describe, expect, it } from "vitest";
import { createEvent } from "@/lib/service";
import { readWorkbook, validate } from "@/lib/validate";
import { freshStore, makeXlsx, ofKind, outbox } from "./helpers";
import { getStore } from "@/lib/store";

const EH = ["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"];
const GH = ["guest_id", "name", "email", "vip"];
const okEvent = ["EV-01", "Annual Client Dinner", 60, "host@example.com", 15, 45];

async function check(buf: Buffer) {
  const { raw, errors } = await readWorkbook(buf);
  if (errors) return { ok: false as const, errors };
  return validate(raw!);
}
const errs = (v: any) => (v.ok ? [] : (v.errors as string[])).join(" | ");

beforeEach(freshStore);

describe("Excel validation", () => {
  it("1. accepts the actual supplied template", async () => {
    const buf = fs.readFileSync(path.join(__dirname, "..", "BasilBrass_Input_Template.xlsx"));
    const v = await check(buf);
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.event).toMatchObject({ event_id: "EV-01", venue_capacity: 60, reminder_gap_minutes: 15, rsvp_window_minutes: 45 });
      expect(v.guests[0]).toMatchObject({ guest_id: "G001", vip: true });
    }
  });
  it("2. rejects a missing Guests sheet", async () => {
    expect(errs(await check(await makeXlsx({ guestsRows: null })))).toMatch(/Missing sheet: "Guests"/);
  });
  it("3. rejects a missing Event sheet", async () => {
    expect(errs(await check(await makeXlsx({ eventRows: null })))).toMatch(/Missing sheet: "Event"/);
  });
  it("4. rejects an empty guest list", async () => {
    expect(errs(await check(await makeXlsx({ guestsRows: [GH] })))).toMatch(/no guests/);
  });
  it("5. rejects a guest with no email and names the row", async () => {
    const v = await check(await makeXlsx({ guestsRows: [GH, ["G001", "A", "", "No"], ["G002", "B", "b@example.com", "No"]] }));
    expect(errs(v)).toMatch(/row 2 \(G001\): email is missing/);
  });
  it("6. rejects an event with no host email", async () => {
    const v = await check(await makeXlsx({ eventRows: [EH, ["EV-01", "Dinner", 60, "", 15, 45]] }));
    expect(errs(v)).toMatch(/host_email is missing/);
  });
  it("7. rejects duplicate guest IDs", async () => {
    const v = await check(await makeXlsx({ guestsRows: [GH, ["G001", "A", "a@example.com", "No"], ["G001", "B", "b@example.com", "No"]] }));
    expect(errs(v)).toMatch(/guest_id "G001" is duplicated/);
  });
  it("8. rejects invalid venue capacity (0, negative, text, fractional)", async () => {
    for (const cap of [0, -5, "lots", 12.5]) {
      const v = await check(await makeXlsx({ eventRows: [EH, ["EV-01", "D", cap, "host@example.com", 15, 45]] }));
      expect(errs(v), String(cap)).toMatch(/venue_capacity/);
    }
  });
  it("rejects malformed emails, missing names, bad reminder/window values, missing event name", async () => {
    const v = await check(await makeXlsx({
      guestsRows: [GH, ["G001", "", "a@example.com", "No"], ["G002", "B", "not-an-email", "No"], ["G003", "C", "c@example.com", "Maybe"]],
      eventRows: [EH, ["EV-01", "", 60, "host@example.com", 0, "soon"]],
    }));
    const e = errs(v);
    expect(e).toMatch(/name is missing/);
    expect(e).toMatch(/not valid/);
    expect(e).toMatch(/vip "Maybe"/);
    expect(e).toMatch(/reminder_gap_minutes "0"/);
    expect(e).toMatch(/rsvp_window_minutes "soon"/);
    expect(e).toMatch(/event_name is missing/);
  });
  it("rejects a header-only / multi-row Event sheet", async () => {
    expect(errs(await check(await makeXlsx({ eventRows: [EH] })))).toMatch(/Event" sheet is empty/);
    expect(errs(await check(await makeXlsx({ eventRows: [EH, okEvent, okEvent] })))).toMatch(/exactly one row/);
  });
  it("is forgiving about formatting: spaced headers, text numbers, Y/N, whitespace, case", async () => {
    const v = await check(await makeXlsx({
      guestsRows: [["Guest ID", "Name", "Email", "VIP"], [" g001 ", "A", "  A@Example.COM ", "y"], ["G002", "B", "b@example.com", ""]],
      eventRows: [["Event ID", "Event Name", "Venue Capacity", "Host Email", "Reminder Gap Minutes", "RSVP Window Minutes"], ["EV-02", "D", "60", "host@example.com", "15", "45"]],
    }));
    expect(v.ok).toBe(true);
    if (v.ok) { expect(v.guests[0]).toMatchObject({ guest_id: "g001", email: "a@example.com", vip: true }); expect(v.guests[1].vip).toBe(false); }
  });
  it("rejects corrupted, empty and non-xlsx uploads without throwing", async () => {
    expect((await readWorkbook(Buffer.alloc(0))).errors?.[0]).toMatch(/empty/);
    expect((await readWorkbook(Buffer.from("a,b,c\n1,2,3"))).errors?.[0]).toMatch(/not a valid \.xlsx/);
    expect((await readWorkbook(Buffer.concat([Buffer.from("PK"), Buffer.from("garbage garbage")]))).errors?.[0]).toMatch(/could not be read/);
  });
  it("strips newlines from values that end up in email headers", async () => {
    const v = await check(await makeXlsx({ eventRows: [EH, ["EV-01", "Dinner\r\nBcc: evil@x.com", 60, "host@example.com", 15, 45]] }));
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.event.event_name).not.toMatch(/[\r\n]/);
  });
  it("invalid file: nothing goes to any guest; the host (only) is told what is wrong", async () => {
    const { rawFromJson } = await import("@/lib/validate");
    const r = await createEvent(rawFromJson({
      event: { event_id: "EV-09", event_name: "D", venue_capacity: 10, host_email: "host@example.com", reminder_gap_minutes: 15, rsvp_window_minutes: 45 },
      guests: [{ guest_id: "G001", name: "A", email: "", vip: "No" }],
    }));
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.status).toBe(400); expect(r.host_notified).toBe(true); }
    expect(await getStore().keys("event:")).toHaveLength(0); // no event, so no guest emails exist
    const rej = (await getStore().get<any[]>("global:rejected"))!.data;
    expect(rej).toHaveLength(1);
    expect(rej[0].to).toBe("host@example.com");
    expect(rej[0].subject).toMatch(/^\[EV-09\] /);
    expect(rej[0].body).toMatch(/email is missing/);
  });
  it("invalid file with no host email: reports errors, cannot email anyone", async () => {
    const { rawFromJson } = await import("@/lib/validate");
    const r = await createEvent(rawFromJson({ event: { event_id: "EV-09", event_name: "D", venue_capacity: 10, host_email: "", reminder_gap_minutes: 15, rsvp_window_minutes: 45 }, guests: [{ guest_id: "G1", name: "A", email: "a@example.com", vip: "No" }] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.host_notified).toBe(false);
    expect(await getStore().get("global:rejected")).toBeNull();
  });
  void outbox; void ofKind;
});
