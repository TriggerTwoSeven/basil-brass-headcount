import { handle, json } from "@/lib/http";
import { googleStatus, sendGmail } from "@/lib/google";
import { guardLocal } from "@/lib/local";
import { ServiceError } from "@/lib/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Sends one email from the connected Gmail to that same address, so you can see it arrive. */
export async function POST(req: Request) {
  return handle(async () => {
    guardLocal(req);
    const g = await googleStatus();
    if (!g.connected || !g.email) throw new ServiceError(400, "Connect Google first.");
    try {
      await sendGmail({ to: g.email, subject: "[Basil & Brass] Test email", body: "This is a test from Basil & Brass. If you can read this, invitations and reports will send from this address." });
    } catch (e: any) {
      throw new ServiceError(502, String(e?.message ?? e).slice(0, 240));
    }
    return json({ ok: true, to: g.email });
  });
}
