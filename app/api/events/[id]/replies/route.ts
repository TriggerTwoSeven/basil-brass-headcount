import { after } from "next/server";
import { handle, json, readJson } from "@/lib/http";
import { kickLoop } from "@/lib/scheduler";
import { receiveReply } from "@/lib/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** A guest's reply: { guest_id | email, text }. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const body = await readJson(req);
    after(() => kickLoop(new URL(req.url).origin));
    return json({ ok: true, ...(await receiveReply((await ctx.params).id, body ?? {})) });
  });
}
