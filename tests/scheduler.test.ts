import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kickLoop, leaseAlive, runTickLoop } from "@/lib/scheduler";
import { getStore } from "@/lib/store";
import { tickAll } from "@/lib/service";
import type { EventState } from "@/lib/types";
import { EV, freshStore, guests, ofKind, start, state } from "./helpers";

beforeEach(freshStore);
afterEach(() => { vi.unstubAllGlobals(); delete process.env.VERCEL; });
const noSleep = async () => {};

describe("background tick loop", () => {
  it("keeps ticking while an event is open and stops by itself when nothing is open", async () => {
    let n = 0;
    const r = await runTickLoop({ sleep: noSleep, tick: async () => [{ status: ++n < 4 ? "running" : "closed" }] });
    expect(r).toMatchObject({ ran: true, ticks: 4, stillRunning: false });
    expect(await leaseAlive()).toBe(false); // released
  });
  it("reports that another link is needed when its time budget ends with events still open", async () => {
    const r = await runTickLoop({ sleep: async () => new Promise((x) => setTimeout(x, 5)), budgetMs: 30, everyMs: 5, tick: async () => [{ status: "running" }] });
    expect(r.ran).toBe(true);
    expect(r.stillRunning).toBe(true);
    expect(r.ticks).toBeGreaterThan(1);
  });
  it("only one loop runs at a time", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const first = runTickLoop({ sleep: noSleep, tick: async () => { await gate; return [{ status: "closed" }]; } });
    await new Promise((x) => setTimeout(x, 20));
    expect(await leaseAlive()).toBe(true);
    const second = await runTickLoop({ sleep: noSleep, tick: async () => [{ status: "closed" }] });
    expect(second.ran).toBe(false);
    release();
    expect((await first).ran).toBe(true);
  });
  it("a crashed loop's lease expires and the next loop takes over", async () => {
    await getStore().put("global:tickloop", { holder: "dead-loop", until: Date.now() - 1000 }, null);
    expect(await leaseAlive()).toBe(false);
    const r = await runTickLoop({ sleep: noSleep, tick: async () => [{ status: "closed" }] });
    expect(r.ran).toBe(true);
  });
  it("sends reminders and closes the window with nobody calling the event", async () => {
    await start(EV, guests(3));
    // simulate the clock passing, without any request touching the event
    const store = getStore();
    const shift = async (ms: number) => { const c = (await store.get<EventState>("event:ev-01"))!; c.data.clockOffset = ms; await store.put("event:ev-01", c.data, c.version); };
    await shift(16 * 60_000);
    expect(await ofKind("reminder")).toHaveLength(0);
    await runTickLoop({ sleep: noSleep, budgetMs: 1, tick: tickAll });
    expect(await ofKind("reminder")).toHaveLength(3);
    await shift(46 * 60_000);
    await runTickLoop({ sleep: noSleep, budgetMs: 1, tick: tickAll });
    expect((await state()).status).toBe("closed");
    expect(await ofKind("final")).toHaveLength(1);
  });
});

describe("kickLoop", () => {
  const stub = () => { const f = vi.fn(async () => ({ ok: true })); vi.stubGlobal("fetch", f); return f; };
  it("does nothing off Vercel (local development and tests)", async () => {
    await start(EV, guests(1));
    const f = stub(); await kickLoop("http://x");
    expect(f).not.toHaveBeenCalled();
  });
  it("on Vercel, starts a loop when an event is open and none is alive", async () => {
    await start(EV, guests(1));
    process.env.VERCEL = "1"; // set after creating the event: the memory-store guard only blocks creating events on Vercel
    const f = stub(); await kickLoop("https://site.example");
    expect(f).toHaveBeenCalledTimes(1);
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe("https://site.example/api/tick?loop=1");
  });
  it("does not start a second loop while one is alive, or when nothing is open", async () => {
    const f = stub();
    process.env.VERCEL = "1";
    await kickLoop("https://site.example"); // no events at all
    expect(f).not.toHaveBeenCalled();
    delete process.env.VERCEL;
    await start(EV, guests(1));
    process.env.VERCEL = "1";
    await getStore().put("global:tickloop", { holder: "alive", until: Date.now() + 20_000 }, null);
    await kickLoop("https://site.example");
    expect(f).not.toHaveBeenCalled();
  });
});
