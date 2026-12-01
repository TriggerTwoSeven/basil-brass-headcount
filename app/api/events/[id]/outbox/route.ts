import { handle, json } from "@/lib/http";
import { getOutbox } from "@/lib/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => json({ emails: await getOutbox((await ctx.params).id) }));
}
