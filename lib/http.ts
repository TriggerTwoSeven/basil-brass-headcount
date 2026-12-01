import { NextResponse } from "next/server";
import { ServiceError } from "./service";

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "cache-control": "no-store" } });
}

/** Every route goes through here: errors become clear JSON, never a crash or a bare 500 page. */
export async function handle(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e: any) {
    if (e instanceof ServiceError) return json({ ok: false, error: e.message, ...e.extra }, e.status);
    console.error("Unhandled error", e);
    return json({ ok: false, error: "Something went wrong on our side. Please try again." }, 500);
  }
}

export async function readJson(req: Request): Promise<any> {
  try {
    return await req.json();
  } catch {
    throw new ServiceError(400, "Request body must be valid JSON.");
  }
}
