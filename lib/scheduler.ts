import { randomUUID } from "crypto";
import { getStore } from "./store";
import { tickAll } from "./service";

/**
 * Vercel has no always-on process, so time-based work (reminders, closing the window) would only happen when
 * somebody happened to call the app. This keeps a "tick" alive while any event is open: one invocation loops
 * for about 50 seconds advancing every running event, then starts the next invocation just before it ends.
 * A lease in the database makes sure only one loop runs at a time; if one dies, its lease expires in seconds and
 * the next request (an upload, a reply, a page load) restarts it. It stops by itself when no event is open.
 */
const KEY = "global:tickloop";
const LEASE_MS = 25_000; // a crashed loop is replaced after this long
export const LOOP_BUDGET_MS = 50_000; // stays inside a 60-second function limit, then hands over to the next link
export const TICK_EVERY_MS = 4_000;

interface Lease { holder: string; until: number }
const enabled = () => !!process.env.VERCEL || process.env.SCHEDULER === "1";
const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function leaseAlive(): Promise<boolean> {
  const cur = await getStore().get<Lease>(KEY);
  return !!cur && cur.data.until > Date.now();
}

async function acquire(holder: string): Promise<boolean> {
  const store = getStore();
  for (let i = 0; i < 5; i++) {
    const cur = await store.get<Lease>(KEY);
    if (cur && cur.data.until > Date.now() && cur.data.holder !== holder) return false;
    if (await store.put(KEY, { holder, until: Date.now() + LEASE_MS }, cur?.version ?? null)) return true;
  }
  return false;
}
async function renew(holder: string): Promise<boolean> {
  const store = getStore();
  const cur = await store.get<Lease>(KEY);
  if (!cur || cur.data.holder !== holder) return false; // someone else took over
  return store.put(KEY, { holder, until: Date.now() + LEASE_MS }, cur.version);
}
async function release(holder: string) {
  const store = getStore();
  const cur = await store.get<Lease>(KEY);
  if (cur && cur.data.holder === holder) await store.put(KEY, { holder, until: 0 }, cur.version);
}

export interface LoopDeps { sleep?: (ms: number) => Promise<void>; budgetMs?: number; everyMs?: number; tick?: () => Promise<{ status: string }[]> }

/** Run one link of the chain. Resolves with whether another link is needed (events are still open). */
export async function runTickLoop(deps: LoopDeps = {}): Promise<{ ran: boolean; ticks: number; stillRunning: boolean }> {
  const sleep = deps.sleep ?? sleepReal, budget = deps.budgetMs ?? LOOP_BUDGET_MS, every = deps.everyMs ?? TICK_EVERY_MS;
  const tick = deps.tick ?? tickAll;
  const me = randomUUID();
  if (!(await acquire(me))) return { ran: false, ticks: 0, stillRunning: true };
  const started = Date.now();
  let ticks = 0, running = true;
  try {
    while (Date.now() - started < budget) {
      const out = await tick();
      ticks++;
      running = out.some((e) => e.status === "running");
      if (!running) break;
      if (!(await renew(me))) return { ran: true, ticks, stillRunning: false }; // another loop owns it now
      await sleep(every);
    }
  } finally {
    await release(me);
  }
  return { ran: true, ticks, stillRunning: running };
}

async function anyRunning(): Promise<boolean> {
  const store = getStore();
  for (const k of await store.keys("event:")) {
    const cur = await store.get<{ status: string }>(k);
    if (cur?.data.status === "running") return true;
  }
  return false;
}

/** Start the loop if it is not already alive and some event is open. Cheap; safe to call from any route. */
export async function kickLoop(origin: string): Promise<void> {
  if (!enabled()) return;
  try {
    if (await leaseAlive()) return;
    if (!(await anyRunning())) return;
    await fetch(`${origin}/api/tick?loop=1`, { method: "POST", signal: AbortSignal.timeout(5000) });
  } catch { /* the next request will try again */ }
}

/** Called at the end of a link that still has open events: start the next link. */
export async function continueChain(origin: string): Promise<void> {
  try { await fetch(`${origin}/api/tick?loop=1`, { method: "POST", signal: AbortSignal.timeout(5000) }); } catch { /* restarted by the next request */ }
}
