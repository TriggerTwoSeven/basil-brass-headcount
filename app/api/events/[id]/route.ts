import { after } from "next/server";
import { handle, json } from "@/lib/http";
import { kickLoop } from "@/lib/scheduler";
import { getView } from "@/lib/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    after(() => kickLoop(new URL(req.url).origin));
    return json(await getView((await ctx.params).id));
  });
}
