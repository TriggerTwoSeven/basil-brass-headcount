import { NextResponse } from "next/server";
import { authUrl, googleConfigured, newState } from "@/lib/google";
import { guardLocal } from "@/lib/local";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Starts the Google sign-in. The user approves access on Google's own page; we never see their password. */
export async function GET(req: Request) {
  try { guardLocal(req); } catch { return NextResponse.json({ ok: false, error: "Only available when running locally." }, { status: 403 }); }
  const url = new URL(req.url);
  if (!googleConfigured()) return NextResponse.redirect(`${url.origin}/settings?error=${encodeURIComponent("Add your Google client ID and secret first.")}`);
  const state = newState();
  const res = NextResponse.redirect(authUrl(url.origin, state));
  res.cookies.set("g_state", state, { httpOnly: true, sameSite: "lax", path: "/api/google", maxAge: 600 });
  return res;
}
