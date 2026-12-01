import { handle, json, readJson } from "@/lib/http";
import { ServiceError, timeTravel } from "@/lib/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Demo helper: jump the event's clock forward. Disabled unless ALLOW_TIME_TRAVEL=1. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    if (process.env.ALLOW_TIME_TRAVEL !== "1") throw new ServiceError(403, "Time travel is disabled on this deployment.");
    const body = await readJson(req);
    const minutes = Number(body?.minutes);
    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 24 * 60) throw new ServiceError(400, "minutes must be a number between 0 and 1440.");
    const s = await timeTravel((await ctx.params).id, minutes);
    return json({ ok: true, status: s.status });
  });
}
