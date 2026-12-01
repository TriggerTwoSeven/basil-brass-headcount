import { handle, json, readJson } from "@/lib/http";
import { getMailSettings, saveMailSettings } from "@/lib/mail";
import { guardLocal } from "@/lib/local";
import { ServiceError } from "@/lib/service";
import { isValidEmail } from "@/lib/validate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  return handle(async () => json(await getMailSettings()));
}

/**
 * Turn real sending on or off. Real sending is OFF by default. When on, only addresses on the allowlist
 * (plus your own connected address) are ever emailed; everything else is recorded but not sent.
 */
export async function POST(req: Request) {
  return handle(async () => {
    guardLocal(req);
    const body = await readJson(req);
    const mode = body?.mode === "live" ? "live" : "log";
    const raw = typeof body?.allowlist === "string" ? body.allowlist : Array.isArray(body?.allowlist) ? body.allowlist.join(",") : "";
    const allowlist = raw.split(/[\s,;]+/).map((x: string) => x.trim().toLowerCase()).filter(Boolean);
    for (const a of allowlist) {
      const ok = a.startsWith("@") ? /^@[a-z0-9.-]+\.[a-z]{2,}$/.test(a) : isValidEmail(a);
      if (!ok) throw new ServiceError(400, `"${a}" is not a valid email address or @domain.`);
    }
    if (mode === "live") {
      const st = await getMailSettings();
      if (!st.provider) throw new ServiceError(400, "Connect your Google account before turning real sending on.");
    }
    await saveMailSettings(mode, allowlist);
    return json({ ok: true, ...(await getMailSettings()) });
  });
}
