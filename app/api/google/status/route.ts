import { handle, json } from "@/lib/http";
import { googleStatus } from "@/lib/google";
import { getMailSettings } from "@/lib/mail";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  return handle(async () => {
    const g = await googleStatus();
    const m = await getMailSettings();
    return json({ ...g, mail: { mode: m.mode, allowlist: m.allowlist, provider: m.provider } });
  });
}
