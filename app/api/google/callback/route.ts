import { NextResponse } from "next/server";
import { connectWithCode } from "@/lib/google";
import { guardLocal } from "@/lib/local";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const back = (q: string) => {
    const r = NextResponse.redirect(`${url.origin}/settings?${q}`);
    r.cookies.delete({ name: "g_state", path: "/api/google" });
    return r;
  };
  try { guardLocal(req); } catch { return NextResponse.json({ ok: false, error: "Only available when running locally." }, { status: 403 }); }
  const err = url.searchParams.get("error");
  if (err) return back(`error=${encodeURIComponent(err === "access_denied" ? "You declined access, so nothing was connected." : err)}`);
  const state = url.searchParams.get("state");
  const cookie = (req.headers.get("cookie") ?? "").split(";").map((c) => c.trim()).find((c) => c.startsWith("g_state="))?.slice(8);
  if (!state || !cookie || state !== cookie) return back(`error=${encodeURIComponent("The sign-in could not be verified. Please try connecting again.")}`);
  const code = url.searchParams.get("code");
  if (!code) return back(`error=${encodeURIComponent("Google did not send a sign-in code.")}`);
  try {
    await connectWithCode(code, url.origin);
    return back("connected=1");
  } catch (e: any) {
    return back(`error=${encodeURIComponent(String(e?.message ?? e).slice(0, 220))}`);
  }
}
