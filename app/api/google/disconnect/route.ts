import { handle, json } from "@/lib/http";
import { disconnectGoogle } from "@/lib/google";
import { saveMailSettings } from "@/lib/mail";
import { guardLocal } from "@/lib/local";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: Request) {
  return handle(async () => {
    guardLocal(req);
    await disconnectGoogle();
    await saveMailSettings("log", []); // disconnecting also turns live sending off
    return json({ ok: true });
  });
}
