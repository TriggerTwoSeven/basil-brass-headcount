import type { FinalLine, Guest } from "./types";

/**
 * Pure seat allocation. Guests are ordered VIPs first, then by the time of the
 * reply that gave their clear answer. A party (guest + plus-ones) is seated only
 * if the whole party fits in the remaining seats; otherwise it is waitlisted and
 * we keep going, so a smaller later party can still take the leftover seats.
 */
export function allocate(guests: Guest[], capacity: number): FinalLine[] {
  const yes = guests
    .filter((g) => g.phase === "YES")
    .sort((a, b) => {
      if (a.vip !== b.vip) return a.vip ? -1 : 1;
      const t = (a.resolvedAt ?? 0) - (b.resolvedAt ?? 0);
      if (t !== 0) return t;
      return (a.resolvedSeq ?? 0) - (b.resolvedSeq ?? 0);
    });

  let remaining = capacity;
  const seated = new Map<string, number>();
  const waitlisted = new Set<string>();
  for (const g of yes) {
    const party = 1 + g.plusOnes;
    if (party <= remaining) {
      seated.set(g.guest_id, party);
      remaining -= party;
    } else {
      waitlisted.add(g.guest_id);
    }
  }

  // Output keeps the original sheet order, one line per guest.
  return guests.map((g): FinalLine => {
    if (seated.has(g.guest_id)) return { guest_id: g.guest_id, status: "ATTENDING", seats: seated.get(g.guest_id)! };
    if (waitlisted.has(g.guest_id)) return { guest_id: g.guest_id, status: "WAITLISTED", seats: 0 };
    if (g.phase === "NO" || g.phase === "OPT_OUT") return { guest_id: g.guest_id, status: "DECLINED", seats: 0 };
    return { guest_id: g.guest_id, status: "NO_REPLY", seats: 0 };
  });
}
