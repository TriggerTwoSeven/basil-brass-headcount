import { json } from "@/lib/http";
import { getMailSettings } from "@/lib/mail";
import { llmProvider } from "@/lib/parseReply";
import { getStore } from "@/lib/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const store = getStore();
  const durable = store.kind !== "memory";
  return json({
    ok: true,
    store: store.kind,
    durable,
    mail_mode: (await getMailSettings()).mode,
    llm: llmProvider() ?? "keyword-fallback",
    time_travel: process.env.ALLOW_TIME_TRAVEL === "1",
    warning: durable ? undefined : "No DATABASE_URL set: state is held in memory and may be lost between requests on serverless.",
  });
}
