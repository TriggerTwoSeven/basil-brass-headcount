import { after } from "next/server";
import { handle, json, readJson } from "@/lib/http";
import { kickLoop } from "@/lib/scheduler";
import { receiveReply, ServiceError } from "@/lib/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** Same as /api/events/:id/replies, with event_id in the body. */
export async function POST(req: Request) {
  return handle(async () => {
    const body = await readJson(req);
    after(() => kickLoop(new URL(req.url).origin));
    const id = body?.event_id;
    if (typeof id !== "string" || !id.trim()) throw new ServiceError(400, "event_id is required.");
    return json({ ok: true, ...(await receiveReply(id.trim(), body)) });
  });
}
