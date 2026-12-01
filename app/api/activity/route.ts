import { handle, json } from "@/lib/http";
import { activityAcrossEvents } from "@/lib/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  return handle(async () => json(await activityAcrossEvents()));
}
