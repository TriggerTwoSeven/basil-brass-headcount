import { handle, json } from "@/lib/http";
import { tickAll } from "@/lib/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** Advance every running event: send due reminders, close windows that have ended. Safe to call as often as you like. */
async function run() {
  return handle(async () => json({ ok: true, events: await tickAll() }));
}
export const GET = run;
export const POST = run;
