import { handle, json } from "@/lib/http";
import { getLog } from "@/lib/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => json({ log: await getLog((await ctx.params).id) }));
}
