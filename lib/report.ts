import { allocate } from "./allocate";
import { normaliseDietary } from "./dietary";
import type { FinalSnapshot, Guest } from "./types";

export function buildSnapshot(guests: Guest[], capacity: number, closedAt: number): FinalSnapshot {
  const lines = allocate(guests, capacity);
  const byId = new Map(guests.map((g) => [g.guest_id, g]));
  let total = 0;
  const dietary: Record<string, number> = {};
  for (const l of lines) {
    if (l.status !== "ATTENDING") continue;
    total += l.seats;
    const g = byId.get(l.guest_id)!;
    let counted = 0;
    for (const d of g.dietary) {
      const key = normaliseDietary(d.requirement);
      if (!key) continue;
      // never count more people with a requirement than are actually seated in the party
      const n = Math.max(0, Math.min(d.people, l.seats - counted));
      if (n === 0) continue;
      dietary[key] = (dietary[key] ?? 0) + n;
      counted += n;
    }
  }
  const escalated = guests
    .filter((g) => g.vip && lines.find((l) => l.guest_id === g.guest_id)?.status === "NO_REPLY")
    .map((g) => g.guest_id);
  return { closedAt, lines, total, dietary, escalated };
}

export function formatFinalBody(s: FinalSnapshot): string {
  const out: string[] = s.lines.map((l) => `${l.guest_id} | ${l.status} | ${l.seats}`);
  const n = (st: string) => s.lines.filter((l) => l.status === st).length;
  const attending = n("ATTENDING");
  out.push("");
  out.push(`Total headcount: ${s.total}`);
  out.push(`Total attending guests: ${attending}`);
  out.push(`Total additional attendees: ${s.total - attending}`);
  out.push(`Total declined: ${n("DECLINED")}`);
  out.push(`Total waitlisted: ${n("WAITLISTED")}`);
  out.push(`Total no-reply: ${n("NO_REPLY")}`);
  out.push("");
  out.push("Dietary requirements:");
  const keys = Object.keys(s.dietary).sort();
  if (keys.length === 0) out.push("none");
  else for (const k of keys) out.push(`${k}: ${s.dietary[k]}`);
  out.push("");
  out.push(`VIP escalations: ${s.escalated.length ? s.escalated.join(", ") : "none"}`);
  return out.join("\n");
}
