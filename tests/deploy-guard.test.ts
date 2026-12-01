import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryStore, setStore } from "@/lib/store";
import { createEvent } from "@/lib/service";
import { rawFromJson } from "@/lib/validate";
import { EV, guests } from "./helpers";

beforeEach(() => { setStore(new MemoryStore()); process.env.DNS_CHECK = "0"; });
afterEach(() => { delete process.env.VERCEL; });

describe("deployment guard", () => {
  it("on Vercel without a database, starting an event fails loudly instead of silently losing it", async () => {
    process.env.VERCEL = "1";
    await expect(createEvent(rawFromJson({ event: EV, guests: guests(2) }))).rejects.toMatchObject({ status: 503 });
  });
  it("off Vercel the in-memory store is fine (local and tests)", async () => {
    const r = await createEvent(rawFromJson({ event: EV, guests: guests(2) }));
    expect(r.ok).toBe(true);
  });
});
