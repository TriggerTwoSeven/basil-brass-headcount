import { handle, json, readJson } from "@/lib/http";
import { processInbound } from "@/lib/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Inbound email webhook: { from, subject, text, message_id }.
 * Wire an inbound-email provider (or a Gmail/Graph poller) to this endpoint.
 * Optionally protect it with INBOUND_SECRET (sent as the x-inbound-secret header).
 */
export async function POST(req: Request) {
  return handle(async () => {
    const secret = process.env.INBOUND_SECRET;
    if (secret && req.headers.get("x-inbound-secret") !== secret) return json({ ok: false, error: "Unauthorized." }, 401);
    return json({ ok: true, ...(await processInbound((await readJson(req)) ?? {})) });
  });
}
