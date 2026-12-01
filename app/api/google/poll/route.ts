import { handle, json } from "@/lib/http";
import { guardLocal } from "@/lib/local";
import { pollGmailIfDue } from "@/lib/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** Check the inbox for guest replies right now. */
export async function POST(req: Request) {
  return handle(async () => {
    guardLocal(req);
    return json({ ok: true, ...(await pollGmailIfDue(true)) });
  });
}
