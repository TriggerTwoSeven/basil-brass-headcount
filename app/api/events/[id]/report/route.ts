import { handle } from "@/lib/http";
import { detailedReport } from "@/lib/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const id = (await ctx.params).id;
    const body = await detailedReport(id);
    return new Response(body, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${id.replace(/[^A-Za-z0-9_.-]/g, "_")}-final-report.csv"` } });
  });
}
