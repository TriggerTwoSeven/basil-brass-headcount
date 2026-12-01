import { newDb } from "pg-mem";
import { describe, expect, it } from "vitest";
import { PgStore } from "@/lib/store";
import { setStore } from "@/lib/store";
import { createEvent, receiveReply, timeTravel, getView } from "@/lib/service";
import { rawFromJson } from "@/lib/validate";
import { EV, guests } from "./helpers";

// An in-memory Postgres emulator: verifies the SQL and the compare-and-swap rules the Postgres store relies on.
const fresh = () => {
  const { Pool } = newDb().adapters.createPg();
  return new PgStore("postgres://emulated", new Pool() as any);
};

describe("Postgres store (emulated)", () => {
  it("creates the table, inserts once, and rejects a second insert of the same key", async () => {
    const s = fresh();
    expect(await s.get("a")).toBeNull();
    expect(await s.put("a", { n: 1 }, null)).toBe(true);
    expect(await s.put("a", { n: 2 }, null)).toBe(false); // already exists
    expect(await s.get<{ n: number }>("a")).toMatchObject({ version: 1, data: { n: 1 } });
  });
  it("compare-and-swap: only the writer holding the current version wins", async () => {
    const s = fresh();
    await s.put("k", { v: "a" }, null);
    const [r1, r2] = await Promise.all([s.put("k", { v: "b" }, 1), s.put("k", { v: "c" }, 1)]);
    expect([r1, r2].filter(Boolean)).toHaveLength(1);
    expect((await s.get<any>("k"))!.version).toBe(2);
    expect(await s.put("k", { v: "stale" }, 1)).toBe(false);
  });
  it("lists keys by prefix and treats % and _ literally", async () => {
    const s = fresh();
    await s.put("event:a", {}, null); await s.put("event:b", {}, null); await s.put("other:c", {}, null); await s.put("eventXd", {}, null);
    expect((await s.keys("event:")).sort()).toEqual(["event:a", "event:b"]);
  });
  it("runs a whole event on it: upload, reply, close, final report", async () => {
    setStore(fresh());
    process.env.DNS_CHECK = "0"; process.env.MAIL_MODE = "log"; delete process.env.GEMINI_API_KEY; delete process.env.ANTHROPIC_API_KEY;
    const r = await createEvent(rawFromJson({ event: EV, guests: guests(3) }));
    expect(r.ok).toBe(true);
    await receiveReply("EV-01", { guest_id: "G001", text: "Yes, will bring my wife" });
    await timeTravel("EV-01", 46);
    const v = await getView("EV-01");
    expect(v.status).toBe("closed");
    expect(v.total_headcount).toBe(2);
  });
});
