import { describe, expect, it } from "vitest";
import { allocate } from "@/lib/allocate";
import type { Guest } from "@/lib/types";

const g = (id: string, over: Partial<Guest> = {}): Guest => ({
  guest_id: id, name: id, email: `${id}@x.org`, vip: false, phase: "YES", plusOnes: 0, dietary: [],
  remindersSent: 0, clarificationsSent: 0, resolvedAt: 0, resolvedSeq: 0, ...over,
});
const st = (lines: ReturnType<typeof allocate>) => Object.fromEntries(lines.map((l) => [l.guest_id, `${l.status}:${l.seats}`]));

describe("seat allocation", () => {
  it("22. VIPs are seated before earlier-replying non-VIPs", () => {
    const r = allocate([g("A", { resolvedAt: 1 }), g("B", { resolvedAt: 2, vip: true })], 1);
    expect(st(r)).toEqual({ A: "WAITLISTED:0", B: "ATTENDING:1" });
  });
  it("23. non-VIPs are ordered by the time they replied, not sheet order", () => {
    const r = allocate([g("A", { resolvedAt: 30 }), g("B", { resolvedAt: 10 }), g("C", { resolvedAt: 20 })], 2);
    expect(st(r)).toEqual({ A: "WAITLISTED:0", B: "ATTENDING:1", C: "ATTENDING:1" });
  });
  it("plus-ones take seats: guest + 2 = 3", () => {
    expect(st(allocate([g("A", { plusOnes: 2 })], 10))).toEqual({ A: "ATTENDING:3" });
  });
  it("25. a party that does not fit whole is waitlisted (never split); a smaller later party still fits", () => {
    const r = allocate([g("A", { resolvedAt: 1, plusOnes: 3 }), g("B", { resolvedAt: 2, plusOnes: 2 }), g("C", { resolvedAt: 3 })], 5);
    expect(st(r)).toEqual({ A: "ATTENDING:4", B: "WAITLISTED:0", C: "ATTENDING:1" });
  });
  it("a VIP party bigger than the whole venue is waitlisted, not partially seated", () => {
    const r = allocate([g("V", { vip: true, plusOnes: 9 }), g("A")], 5);
    expect(st(r)).toEqual({ V: "WAITLISTED:0", A: "ATTENDING:1" });
  });
  it("maps non-attending phases to DECLINED / NO_REPLY and keeps sheet order", () => {
    const r = allocate([g("A", { phase: "NO" }), g("B", { phase: "OPT_OUT" }), g("C", { phase: "AWAITING" }), g("D", { phase: "UNCLEAR_FINAL" }), g("E")], 9);
    expect(r.map((l) => l.guest_id)).toEqual(["A", "B", "C", "D", "E"]);
    expect(st(r)).toEqual({ A: "DECLINED:0", B: "DECLINED:0", C: "NO_REPLY:0", D: "NO_REPLY:0", E: "ATTENDING:1" });
  });
  it("24. property: capacity is never exceeded and VIPs are never displaced by non-VIPs", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
    for (let n = 0; n < 500; n++) {
      const cap = 1 + Math.floor(rnd() * 30);
      const gs = Array.from({ length: 1 + Math.floor(rnd() * 25) }, (_, i) =>
        g(`G${i}`, { vip: rnd() < 0.25, plusOnes: Math.floor(rnd() * 4), resolvedAt: Math.floor(rnd() * 1000), resolvedSeq: i, phase: rnd() < 0.8 ? "YES" : "NO" }));
      const out = allocate(gs, cap);
      expect(out.reduce((a, l) => a + l.seats, 0)).toBeLessThanOrEqual(cap);
      // VIP priority: anyone seated when only VIPs compete must still be seated when non-VIPs join
      const vipOnly = allocate(gs.filter((x) => x.vip), cap);
      for (const l of vipOnly) {
        if (l.status === "ATTENDING") expect(out.find((o) => o.guest_id === l.guest_id)!.status).toBe("ATTENDING");
      }
      // determinism
      expect(allocate(gs, cap)).toEqual(out);
    }
  });
});
