import { beforeEach, describe, expect, it } from "vitest";
import { advance, getView, timeTravel, detailedReport } from "@/lib/service";
import { EV, finalLines, freshStore, guests, ofKind, outbox, say, start, state } from "./helpers";

beforeEach(freshStore);
const CLOSE = 46; // minutes: just past the 45-minute window

describe("invitations", () => {
  it("9. every guest gets exactly one invitation, subject starts with the event ID, and re-running adds none", async () => {
    await start(EV, guests(5));
    for (let i = 0; i < 4; i++) await advance("EV-01");
    const inv = await ofKind("invite");
    expect(inv).toHaveLength(5);
    expect(new Set(inv.map((o) => o.to)).size).toBe(5);
    for (const o of await outbox()) expect(o.subject.startsWith("[EV-01] ")).toBe(true);
    expect(inv[0].subject).toBe("[EV-01] Invitation to Annual Client Dinner");
    expect(inv[0].body).toMatch(/Are you coming/);
    expect(inv[0].body).toMatch(/bringing anyone/);
    expect(inv[0].body).toMatch(/dietary/);
    expect(inv.every((o) => o.status === "logged")).toBe(true); // honest: logged, not "sent"
  });
  it("uploading an event ID that already exists starts a fresh run (re-running the same file works)", async () => {
    await start(EV, guests(2));
    await say("G001", "yes");
    const { createEvent, existingEventWarning } = await import("@/lib/service");
    const { rawFromJson } = await import("@/lib/validate");
    expect((await existingEventWarning("EV-01"))[0]).toMatch(/already exists.*1 reply.*replace it/);
    const r = await createEvent(rawFromJson({ event: EV, guests: guests(2) }));
    expect(r.ok).toBe(true);
    const s = await state();
    expect(Object.keys(s.replies)).toHaveLength(0); // the old run's replies are gone
    expect(s.guests.every((g) => g.phase === "AWAITING")).toBe(true);
    expect(await ofKind("invite")).toHaveLength(2); // exactly one invitation per guest in the new run
  });
});

describe("replies", () => {
  it("10-12. accept, decline, one plus-one", async () => {
    await start(EV, guests(3));
    await say("G001", "Yes, I'll be attending.");
    await say("G002", "Sorry, I cannot attend.");
    await say("G003", "Yes, will bring my wife");
    await timeTravel("EV-01", CLOSE);
    expect(await finalLines()).toEqual(["G001 | ATTENDING | 1", "G002 | DECLINED | 0", "G003 | ATTENDING | 2"]);
  });
  it("13-14. multiple plus-ones and dietary requirements counted from confirmed attendees only", async () => {
    await start({ ...EV, venue_capacity: 4 }, guests(3));
    await say("G001", "Count me in, bringing 2 friends. One is vegan and I'm gluten free"); // party 3
    await say("G002", "Yes I'm vegetarian"); // party 1 -> total 4
    await say("G003", "Yes, vegetarian, with my husband"); // party 2 doesn't fit -> waitlisted, diet NOT counted
    await timeTravel("EV-01", CLOSE);
    const f = (await ofKind("final"))[0];
    expect(await finalLines()).toEqual(["G001 | ATTENDING | 3", "G002 | ATTENDING | 1", "G003 | WAITLISTED | 0"]);
    expect(f.body).toMatch(/Total headcount: 4/);
    expect(f.body).toMatch(/Total attending guests: 2/);
    expect(f.body).toMatch(/Total additional attendees: 2/);
    expect(f.body).toMatch(/Total waitlisted: 1/);
    expect(f.body).toMatch(/vegan: 1\n/);
    expect(f.body).toMatch(/gluten-free: 1\n/);
    expect(f.body).toMatch(/vegetarian: 1\n/); // only G002, not the waitlisted G003
  });
  it("15. maybe -> exactly one clarification email, with the prescribed subject", async () => {
    await start(EV, guests(1));
    const r = await say("G001", "Maybe, I'll confirm.");
    expect(r.guest_phase).toBe("CLARIFYING");
    const c = await ofKind("clarification");
    expect(c).toHaveLength(1);
    expect(c[0].subject).toBe("[EV-01] Please confirm your attendance");
    expect(c[0].body).toMatch(/Could you please confirm whether you will be attending/);
  });
  it("16. still unclear after clarification -> not attending, no second clarification", async () => {
    await start(EV, guests(1));
    await say("G001", "maybe");
    await say("G001", "not sure yet, will let you know");
    await say("G001", "hmm possibly");
    expect(await ofKind("clarification")).toHaveLength(1);
    await timeTravel("EV-01", CLOSE);
    expect(await finalLines()).toEqual(["G001 | NO_REPLY | 0"]);
  });
  it("clear answer after the clarification is accepted", async () => {
    await start(EV, guests(1));
    await say("G001", "maybe");
    await say("G001", "Yes, I can make it, plus one");
    await timeTravel("EV-01", CLOSE);
    expect(await finalLines()).toEqual(["G001 | ATTENDING | 2"]);
  });
  it("17. do-not-contact: counted as not attending and never emailed again", async () => {
    await start(EV, guests(2));
    await say("G001", "Please don't email me again.");
    const before = (await outbox()).filter((o) => o.to === "guest1@example.com").length;
    await timeTravel("EV-01", 16);
    await timeTravel("EV-01", 16);
    await timeTravel("EV-01", CLOSE);
    expect((await outbox()).filter((o) => o.to === "guest1@example.com").length).toBe(before);
    expect(await finalLines()).toEqual(["G001 | DECLINED | 0", "G002 | NO_REPLY | 0"]);
  });
  it("35. contradictory reply -> clarification, not a guess; later reversal: latest clear reply wins", async () => {
    await start(EV, guests(2));
    const r = await say("G001", "Yes I will come, but unfortunately I can't make it");
    expect(r.guest_phase).toBe("CLARIFYING");
    await say("G002", "Yes, count me in");
    await say("G002", "Sorry, something came up, I cannot attend");
    await timeTravel("EV-01", CLOSE);
    expect((await finalLines())[1]).toBe("G002 | DECLINED | 0");
  });
  it("auto-replies are ignored and do not trigger clarification emails (no mail loops)", async () => {
    await start(EV, guests(1));
    await say("G001", "Out of office until Monday, this is an automatic reply");
    expect(await ofKind("clarification")).toHaveLength(0);
    expect((await state()).guests[0].phase).toBe("AWAITING");
  });
  it("API refuses empty text, unknown guests, and missing identifiers", async () => {
    await start(EV, guests(1));
    await expect(say("G001", "   ")).rejects.toMatchObject({ status: 400 });
    await expect(say("G999", "yes")).rejects.toMatchObject({ status: 404 });
    const { receiveReply } = await import("@/lib/service");
    await expect(receiveReply("EV-01", { text: "yes" })).rejects.toMatchObject({ status: 400 });
    await expect(receiveReply("NOPE", { guest_id: "G001", text: "yes" })).rejects.toMatchObject({ status: 404 });
  });
  it("a reply can be matched by email address (case-insensitive)", async () => {
    await start(EV, guests(2));
    const { receiveReply } = await import("@/lib/service");
    const r = await receiveReply("EV-01", { email: "GUEST2@Example.com", text: "yes" });
    expect(r.guest_id).toBe("G002");
  });
});

describe("reminders", () => {
  it("18. reminder after the configured gap, not before", async () => {
    await start(EV, guests(2));
    await timeTravel("EV-01", 14);
    expect(await ofKind("reminder")).toHaveLength(0);
    await timeTravel("EV-01", 2); // t=16
    expect(await ofKind("reminder")).toHaveLength(2);
    expect((await ofKind("reminder"))[0].subject).toMatch(/^\[EV-01\] Reminder 1/);
  });
  it("19. never more than two reminders, and none after the window closes", async () => {
    await start(EV, guests(2));
    for (const m of [16, 16, 5, 5, 5, 5]) await timeTravel("EV-01", m); // well past close
    const rem = await ofKind("reminder");
    expect(rem).toHaveLength(4); // 2 guests x 2
    for (const g of ["guest1@example.com", "guest2@example.com"]) expect(rem.filter((o) => o.to === g)).toHaveLength(2);
  });
  it("20. no reminder after a decline", async () => {
    await start(EV, guests(2));
    await say("G001", "Sorry, I can't attend");
    await timeTravel("EV-01", 16);
    await timeTravel("EV-01", 16);
    expect((await ofKind("reminder")).filter((o) => o.to === "guest1@example.com")).toHaveLength(0);
    expect((await ofKind("reminder")).filter((o) => o.to === "guest2@example.com")).toHaveLength(2);
  });
  it("21. no reminder after a do-not-contact request, and none after a valid reply", async () => {
    await start(EV, guests(3));
    await say("G001", "unsubscribe me please");
    await say("G002", "Yes!");
    await timeTravel("EV-01", 16);
    expect((await ofKind("reminder")).map((o) => o.to)).toEqual(["guest3@example.com"]);
  });
  it("a gap that is not smaller than the window sends no reminders at all", async () => {
    await start({ ...EV, reminder_gap_minutes: 60 }, guests(2));
    await timeTravel("EV-01", 30);
    await timeTravel("EV-01", 30);
    expect(await ofKind("reminder")).toHaveLength(0);
    expect((await state()).status).toBe("closed");
  });
});

describe("closing the window", () => {
  it("26-27. silent VIP: not counted, host escalated with the prescribed subject, before the final report", async () => {
    await start(EV, guests(4, [4]));
    await say("G001", "yes");
    await timeTravel("EV-01", CLOSE);
    const esc = await ofKind("escalation");
    expect(esc).toHaveLength(1);
    expect(esc[0].subject).toBe("[EV-01] ESCALATION [G004]");
    expect(esc[0].to).toBe("host@example.com");
    expect(esc[0].body).toMatch(/Guest 4/);
    expect(esc[0].body).toMatch(/G004/);
    expect((await ofKind("final"))[0].body).toMatch(/G004 \| NO_REPLY \| 0/);
    expect((await ofKind("final"))[0].body).toMatch(/VIP escalations: G004/);
    const all = await outbox();
    expect(all.findIndex((o) => o.kind === "escalation")).toBeLessThan(all.findIndex((o) => o.kind === "final"));
  });
  it("a non-VIP who stays silent is NO_REPLY with no escalation; a VIP who declined is not escalated", async () => {
    await start(EV, guests(3, [3]));
    await say("G003", "Sorry, can't make it");
    await timeTravel("EV-01", CLOSE);
    expect(await ofKind("escalation")).toHaveLength(0);
    expect(await finalLines()).toEqual(["G001 | NO_REPLY | 0", "G002 | NO_REPLY | 0", "G003 | DECLINED | 0"]);
  });
  it("28-29. window closes on time: exactly one 'Final headcount' email in the exact required format", async () => {
    await start(EV, guests(4, [4]));
    await say("G001", "yes plus 1");
    await say("G002", "can't make it");
    await timeTravel("EV-01", 44);
    expect(await ofKind("final")).toHaveLength(0);
    expect((await state()).status).toBe("running");
    await timeTravel("EV-01", 2);
    for (let i = 0; i < 3; i++) await advance("EV-01");
    const f = await ofKind("final");
    expect(f).toHaveLength(1);
    expect(f[0].subject).toBe("[EV-01] Final headcount");
    expect(f[0].to).toBe("host@example.com");
    expect(f[0].body.split("\n").slice(0, 4)).toEqual(["G001 | ATTENDING | 2", "G002 | DECLINED | 0", "G003 | NO_REPLY | 0", "G004 | NO_REPLY | 0"]);
    expect(f[0].body).toMatch(/Total headcount: 2/);
    expect(f[0].body).toMatch(/Dietary requirements:\nnone/);
  });
  it("waitlisted guests are told clearly, once, at close", async () => {
    await start({ ...EV, venue_capacity: 1 }, guests(2));
    await say("G001", "yes");
    await say("G002", "yes");
    await timeTravel("EV-01", CLOSE);
    const w = await ofKind("waitlist");
    expect(w).toHaveLength(1);
    expect(w[0].to).toBe("guest2@example.com");
    expect(w[0].subject).toMatch(/^\[EV-01\] You are on the waitlist/);
    expect(w[0].body).toMatch(/WAITLIST/);
  });
  it("34. a reply after the window closes is recorded but never changes the final report", async () => {
    await start(EV, guests(2));
    await say("G001", "yes");
    await timeTravel("EV-01", CLOSE);
    const before = (await ofKind("final"))[0].body;
    const r = await say("G002", "Yes! I'll be there");
    expect(r.counted).toBe(false);
    expect(r.effect).toMatch(/after the RSVP window closed/);
    expect(await ofKind("final")).toHaveLength(1);
    expect((await ofKind("final"))[0].body).toBe(before);
    expect((await getView("EV-01")).guests[1].status).toBe("NO_REPLY");
  });
  it("the report comes from persisted state: detailed CSV has guest-level dietary info; unavailable while open", async () => {
    await start(EV, guests(2));
    await expect(detailedReport("EV-01")).rejects.toMatchObject({ status: 409 });
    await say("G001", "Yes, vegetarian, bringing my wife who is vegan");
    await timeTravel("EV-01", CLOSE);
    const csv = await detailedReport("EV-01");
    expect(csv).toMatch(/"G001","Guest 1".*"ATTENDING"/);
    expect(csv).toMatch(/vegetarian x1/);
    expect(csv).toMatch(/vegan x1/);
  });
  it("caterer rule: every email ever created goes only to this event's guests or its host", async () => {
    await start(EV, guests(6, [6]));
    await say("G001", "yes");
    await say("G002", "maybe");
    await say("G003", "no");
    await timeTravel("EV-01", 16);
    await timeTravel("EV-01", CLOSE);
    const ok = new Set(["host@example.com", ...guests(6).map((g) => g.email)]);
    for (const o of await outbox()) expect(ok.has(o.to)).toBe(true);
    expect((await outbox()).some((o) => /cater/i.test(o.to))).toBe(false);
  });
  it("dashboard view reflects persisted data and a seat meter; time-based view is idempotent", async () => {
    await start({ ...EV, venue_capacity: 2 }, guests(3));
    await say("G001", "yes plus 1");
    await say("G002", "yes");
    const v = await getView("EV-01");
    expect(v.provisional).toBe(true);
    expect(v.total_headcount).toBe(2);
    expect(v.guests.map((g) => g.status)).toEqual(["ATTENDING", "WAITLISTED", "NO_REPLY"]);
    expect(await getView("EV-01")).toEqual(v);
  });
});
