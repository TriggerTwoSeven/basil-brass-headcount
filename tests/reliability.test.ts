import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { advance, processInbound, receiveReply, setTransport, timeTravel } from "@/lib/service";
import { FileStore, setStore } from "@/lib/store";
import type { Transport } from "@/lib/mail";
import { EV, finalLines, freshStore, guest, guests, ofKind, outbox, start, state } from "./helpers";

beforeEach(freshStore);
afterEach(() => { setTransport(undefined); process.env.MAIL_MODE = "log"; delete process.env.MAIL_ALLOWLIST; });

describe("inbound email webhook", () => {
  it("30. a duplicate delivery of the same message is processed once", async () => {
    await start(EV, guests(2));
    const msg = { from: "Guest 1 <guest1@example.com>", subject: "Re: [EV-01] Invitation to Annual Client Dinner", text: "Yes, will bring my wife", message_id: "<abc@mail>" };
    const a = await processInbound(msg);
    const b = await processInbound(msg);
    const c = await processInbound(msg);
    expect((a as any).duplicate).toBe(false);
    expect((b as any).duplicate).toBe(true);
    expect((c as any).duplicate).toBe(true);
    expect((await state()).replies["G001"]).toHaveLength(1);
    expect((await state()).guests[0].plusOnes).toBe(1);
  });
  it("same message delivered concurrently is still processed once", async () => {
    await start(EV, guests(1));
    const msg = { from: "guest1@example.com", subject: "[EV-01] Re", text: "yes", message_id: "m-1" };
    await Promise.all(Array.from({ length: 6 }, () => processInbound(msg)));
    expect((await state()).replies["G001"]).toHaveLength(1);
  });
  it("unrelated, unknown-sender and wrong-event emails never change a guest", async () => {
    await start(EV, guests(2));
    const r1 = await processInbound({ from: "guest1@example.com", subject: "Lunch tomorrow?", text: "yes" });
    const r2 = await processInbound({ from: "stranger@else.com", subject: "[EV-01] Re: invite", text: "yes" });
    const r3 = await processInbound({ from: "guest1@example.com", subject: "[EV-99] Re: invite", text: "yes" });
    for (const r of [r1, r2, r3]) expect((r as any).accepted).toBe(false);
    expect(Object.keys((await state()).replies)).toHaveLength(0);
  });
  it("quoted history in a reply is not interpreted as the guest's words", async () => {
    await start(EV, guests(1));
    await processInbound({ from: "guest1@example.com", subject: "Re: [EV-01] Invitation", message_id: "q1",
      text: "Sorry, can't make it.\n\nOn Mon, Host wrote:\n> Are you coming? Please say yes" });
    expect((await state()).guests[0].phase).toBe("NO");
  });
});

describe("background processing", () => {
  it("31. duplicate/concurrent background jobs never double-send a reminder or the final report", async () => {
    await start(EV, guests(5));
    await timeTravel("EV-01", 16);
    await Promise.all(Array.from({ length: 10 }, () => advance("EV-01")));
    expect(await ofKind("reminder")).toHaveLength(5);
    await timeTravel("EV-01", 46);
    await Promise.all(Array.from({ length: 10 }, () => advance("EV-01")));
    expect(await ofKind("final")).toHaveLength(1);
    const keys = (await outbox()).map((o) => o.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
  it("33. server restart: a brand-new process resumes from persisted state without repeating anything", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bb-"));
    setStore(new FileStore(dir));
    await start(EV, guests(3));
    await receiveReply("EV-01", { guest_id: "G001", text: "yes" });
    await timeTravel("EV-01", 16);
    expect(await ofKind("reminder")).toHaveLength(2);
    // "restart": drop every in-memory object, open the same data directory
    setStore(new FileStore(dir));
    await advance("EV-01");
    expect(await ofKind("invite")).toHaveLength(3);
    expect(await ofKind("reminder")).toHaveLength(2);
    expect((await state()).guests[0].phase).toBe("YES");
    await timeTravel("EV-01", 16); // second reminder still fires after the restart
    expect(await ofKind("reminder")).toHaveLength(4);
    await timeTravel("EV-01", 46);
    expect(await ofKind("final")).toHaveLength(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it("a window that expired while the server was down is closed on the next request", async () => {
    await start(EV, guests(2));
    await timeTravel("EV-01", 500);
    expect((await state()).status).toBe("closed");
    expect(await ofKind("final")).toHaveLength(1);
  });
});

describe("email provider outage", () => {
  function liveMode(t: Transport) {
    process.env.MAIL_MODE = "live";
    process.env.MAIL_ALLOWLIST = "@guests.org,host@hosts.org";
    setTransport(t);
  }
  const G = [guest(1, { email: "a@guests.org" }), guest(2, { email: "b@guests.org" })];
  const E = { ...EV, host_email: "host@hosts.org" };

  it("32. failed sends are recorded as failed (not sent) and retried until they succeed, exactly once each", async () => {
    let down = true;
    const delivered: string[] = [];
    liveMode({ async send(e) { if (down) throw new Error("provider 503"); delivered.push(`${e.to}|${e.subject}`); } });
    await start(E, G);
    let ob = await outbox();
    expect(ob.every((o) => o.status === "failed")).toBe(true);
    expect(ob[0].error).toMatch(/503/);
    down = false;
    await advance("EV-01");
    ob = await outbox();
    expect(ob.every((o) => o.status === "sent")).toBe(true);
    await advance("EV-01");
    await advance("EV-01");
    expect(delivered).toHaveLength(2);
    expect(new Set(delivered).size).toBe(2);
  });
  it("one failing recipient does not stop the others; permanent failures stop after 3 attempts", async () => {
    const delivered: string[] = [];
    liveMode({ async send(e) { if (e.to === "a@guests.org") throw new Error("mailbox full"); delivered.push(e.to); } });
    await start(E, G);
    for (let i = 0; i < 6; i++) await advance("EV-01");
    expect(delivered).toEqual(["b@guests.org"]);
    const a = (await outbox()).find((o) => o.to === "a@guests.org")!;
    expect(a.status).toBe("failed");
    expect(a.attempts).toBe(3);
  });
  it("a reminder queued during an outage is suppressed if the guest declines before it sends", async () => {
    let down = true;
    const delivered: string[] = [];
    liveMode({ async send(e) { if (down) throw new Error("503"); delivered.push(e.subject); } });
    await start(E, G);
    down = false; await advance("EV-01");
    down = true; await timeTravel("EV-01", 16); // reminders queued, fail
    await receiveReply("EV-01", { guest_id: "G001", text: "Sorry, can't make it" });
    down = false; await advance("EV-01");
    const rem = (await outbox()).filter((o) => o.kind === "reminder");
    expect(rem.find((o) => o.to === "a@guests.org")!.status).toBe("suppressed");
    expect(rem.find((o) => o.to === "b@guests.org")!.status).toBe("sent");
  });
  it("live mode never sends to addresses outside the allowlist or to reserved domains", async () => {
    const delivered: string[] = [];
    liveMode({ async send(e) { delivered.push(e.to); } });
    await start({ ...E }, [guest(1, { email: "a@guests.org" }), guest(2, { email: "x@example.com" }), guest(3, { email: "y@other.com" })]);
    expect(delivered).toEqual(["a@guests.org"]);
    expect((await outbox()).filter((o) => o.status === "logged")).toHaveLength(2);
  });
  it("default mode is log-only: nothing is ever reported as 'sent'", async () => {
    await start(EV, guests(3));
    expect((await outbox()).every((o) => o.status === "logged")).toBe(true);
  });
});

describe("concurrency", () => {
  it("36. concurrent replies competing for the final seat: capacity holds and the result is deterministic", async () => {
    await start({ ...EV, venue_capacity: 3 }, guests(6));
    await Promise.all(["G001", "G002", "G003", "G004", "G005", "G006"].map((g) => receiveReply("EV-01", { guest_id: g, text: "Yes, bringing my wife" })));
    await timeTravel("EV-01", 46);
    const lines = await finalLines();
    const seats = lines.map((l) => Number(l.split(" | ")[2]));
    expect(seats.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(3);
    expect(lines.filter((l) => l.includes("ATTENDING"))).toHaveLength(1); // parties of 2: only one fits in 3 seats
    expect(lines.filter((l) => l.includes("WAITLISTED"))).toHaveLength(5);
    // the winner is the earliest-recorded reply
    const s = await state();
    const first = Object.entries(s.replies).sort((a, b) => a[1][0].seq - b[1][0].seq)[0][0];
    expect(lines.find((l) => l.startsWith(first))).toMatch(/ATTENDING/);
  });
  it("VIP replying last still gets the seat over everyone who replied first", async () => {
    await start({ ...EV, venue_capacity: 2 }, guests(4, [4]));
    for (const g of ["G001", "G002", "G003"]) await receiveReply("EV-01", { guest_id: g, text: "yes" });
    await receiveReply("EV-01", { guest_id: "G004", text: "yes" });
    await timeTravel("EV-01", 46);
    expect(await finalLines()).toEqual(["G001 | ATTENDING | 1", "G002 | WAITLISTED | 0", "G003 | WAITLISTED | 0", "G004 | ATTENDING | 1"]);
  });
  it("a guest's capacity-exceeding plus-one request is waitlisted whole, never split", async () => {
    await start({ ...EV, venue_capacity: 2 }, guests(2));
    await receiveReply("EV-01", { guest_id: "G001", text: "yes, we are three people" });
    await receiveReply("EV-01", { guest_id: "G002", text: "yes" });
    await timeTravel("EV-01", 46);
    expect(await finalLines()).toEqual(["G001 | WAITLISTED | 0", "G002 | ATTENDING | 1"]);
  });
});
