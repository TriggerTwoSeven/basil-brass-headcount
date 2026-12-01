import { after } from "next/server";
import { handle, json } from "@/lib/http";
import { continueChain, runTickLoop } from "@/lib/scheduler";
import { tickAll } from "@/lib/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * GET/POST /api/tick           one quick pass: send due reminders, close windows that have ended.
 * POST     /api/tick?loop=1    start a background loop (about 50 seconds) that keeps doing that while any
 *                              event is open, then hands over to the next loop. Returns at once.
 */
async function run(req: Request) {
  return handle(async () => {
    const url = new URL(req.url);
    if (url.searchParams.get("loop") === "1") {
      after(async () => {
        const r = await runTickLoop();
        if (r.ran && r.stillRunning) await continueChain(url.origin);
      });
      return json({ ok: true, loop: "started" }, 202);
    }
    return json({ ok: true, events: await tickAll() });
  });
}
export const GET = run;
export const POST = run;
