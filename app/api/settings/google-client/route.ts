import fs from "fs";
import path from "path";
import { handle, json, readJson } from "@/lib/http";
import { googleConfigured } from "@/lib/google";
import { guardLocal } from "@/lib/local";
import { ServiceError } from "@/lib/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  return handle(async () => json({ configured: googleConfigured() }));
}

/** Saves the Google OAuth client ID and secret to .env.local (git-ignored) and applies them immediately. Never echoed back. */
export async function POST(req: Request) {
  return handle(async () => {
    guardLocal(req);
    const b = await readJson(req);
    const id = typeof b?.client_id === "string" ? b.client_id.trim() : "";
    const secret = typeof b?.client_secret === "string" ? b.client_secret.trim() : "";
    if (!/^[0-9]+-[A-Za-z0-9_]+\.apps\.googleusercontent\.com$/.test(id)) throw new ServiceError(400, 'The client ID should look like "123456789-abc123.apps.googleusercontent.com".');
    if (secret.length < 12 || /[\s"'`#$\\]/.test(secret)) throw new ServiceError(400, "The client secret looks incomplete or has extra characters. Copy it again.");
    const file = path.join(process.cwd(), ".env.local");
    const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n") : [];
    const set = (k: string, v: string) => {
      const i = lines.findIndex((l) => l.replace(/^#\s*/, "").startsWith(k + "="));
      if (i >= 0) lines[i] = `${k}=${v}`; else lines.push(`${k}=${v}`);
    };
    set("GOOGLE_CLIENT_ID", id); set("GOOGLE_CLIENT_SECRET", secret);
    fs.writeFileSync(file, lines.join("\n").replace(/\n*$/, "\n"), { mode: 0o600 });
    process.env.GOOGLE_CLIENT_ID = id; process.env.GOOGLE_CLIENT_SECRET = secret;
    return json({ ok: true, configured: true });
  });
}
