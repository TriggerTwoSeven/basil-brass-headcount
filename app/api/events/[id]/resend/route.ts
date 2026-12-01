import { handle, json } from "@/lib/http";
import { guardLocal } from "@/lib/local";
import { resendRecorded } from "@/lib/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** Send emails that were held back (recorded only) because their address was not yet allowed. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    guardLocal(req);
    return json({ ok: true, ...(await resendRecorded((await ctx.params).id)) });
  });
}
