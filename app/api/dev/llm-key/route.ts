import fs from "fs";
import path from "path";
import { handle, json, readJson } from "@/lib/http";
import { llmProvider, parseReply } from "@/lib/parseReply";
import { ServiceError } from "@/lib/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * LOCAL DEVELOPMENT ONLY. Lets you paste an LLM API key into the app instead of editing .env.local.
 * Refuses to run in production or for non-localhost hosts. The key is written to .env.local (git-ignored)
 * and applied to the running server; it is never returned to the browser or logged.
 */
function guard(req: Request) {
  const host = (req.headers.get("host") ?? "").split(":")[0];
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "[::1]"].includes(host))
    throw new ServiceError(403, "Key setup is only available when running locally.");
}

export async function GET(req: Request) {
  return handle(async () => {
    guard(req);
    return json({ provider: llmProvider() ?? "keyword-fallback", model: process.env.GEMINI_MODEL ?? "gemini-3.5-flash", has_key: !!process.env.GEMINI_API_KEY });
  });
}

const SAMPLES = [
  "Yes, will bring my wife, she is vegetarian",
  "maybe, let me check",
  "haan aa raha hu, 2 friends bhi aa rahe hain, one is jain",
];

export async function POST(req: Request) {
  return handle(async () => {
    guard(req);
    const body = await readJson(req);
    const provider = body?.provider === "anthropic" ? "anthropic" : "gemini";
    let key = typeof body?.key === "string" ? body.key.trim() : "";
    const retest = !key && provider === "gemini" && !!process.env.GEMINI_API_KEY; // re-test the saved key (optionally with a new model)
    if (retest) key = process.env.GEMINI_API_KEY!;
    const model = typeof body?.model === "string" ? body.model.trim() : "";
    // accept any key shape (Google/Anthropic formats change), but never whitespace, quotes, "#" or "$":
    // those could break or inject into .env.local
    if (!retest && key.length < 20) throw new ServiceError(400, `Only ${key.length} characters arrived. A full key is about 39 or more. Copy the whole key again.`);
    if (key.length > 400 || /[\s"'`#$\\]/.test(key) || /[^\x21-\x7e]/.test(key))
      throw new ServiceError(400, `The pasted text (${key.length} characters) has spaces, quotes or other characters a key should not contain. Copy the key again without surrounding text.`);
    if (key.startsWith("ghp_") || key.startsWith("github_pat_")) throw new ServiceError(400, "That is a GitHub token, not an AI key. Gemini keys are created at aistudio.google.com/apikey.");
    if (model && !/^[A-Za-z0-9._\-]{3,80}$/.test(model)) throw new ServiceError(400, "Model name looks invalid.");

    const kName = provider === "gemini" ? "GEMINI_API_KEY" : "ANTHROPIC_API_KEY";
    const mName = provider === "gemini" ? "GEMINI_MODEL" : "ANTHROPIC_MODEL";
    const file = path.join(process.cwd(), ".env.local");
    let lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n") : [];
    const set = (name: string, val: string) => {
      const i = lines.findIndex((l) => l.replace(/^#\s*/, "").startsWith(name + "="));
      if (i >= 0) lines[i] = `${name}=${val}`;
      else lines.push(`${name}=${val}`);
    };
    if (!retest) set(kName, key);
    if (model) set(mName, model);
    fs.writeFileSync(file, lines.filter((l, i) => l !== "" || i < lines.length - 1).join("\n").replace(/\n*$/, "\n"), { mode: 0o600 });
    process.env[kName] = key;
    if (model) process.env[mName] = model;
    process.env.LLM_PROVIDER = provider;

    // prove it works on real sample replies; report only what the model returned, never the key
    const results = [];
    for (const text of SAMPLES) {
      const p = await parseReply(text, { guestName: "Test Guest", eventName: "Key check", isClarificationReply: false });
      results.push({ text, intent: p.intent, plus_ones: p.plus_ones, dietary: p.dietary, source: p.source, provider: p.provider ?? null });
    }
    const working = results.some((r) => r.source === "llm");
    let diagnosis: string | undefined;
    if (!working && provider === "gemini") {
      // say exactly why (HTTP status and Google's message; never the key)
      try {
        const m = process.env.GEMINI_MODEL ?? "gemini-3.5-flash";
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
          method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({ contents: [{ parts: [{ text: "ok" }] }] }), signal: AbortSignal.timeout(20000),
        });
        const t = await r.text();
        let msg = ""; try { msg = JSON.parse(t)?.error?.message ?? ""; } catch {}
        diagnosis = r.ok ? `Gemini answered a plain request (HTTP ${r.status}), but its reply could not be used in time or in the expected format. Try gemini-3.1-flash-lite.`
          : r.status === 404 ? `Model "${m}" was not found for this key (HTTP 404). Try gemini-3.5-flash or gemini-3.1-flash-lite.`
          : `HTTP ${r.status}: ${msg.slice(0, 200) || "no details"}`;
      } catch (e: any) { diagnosis = `Could not reach Google: ${String(e?.message ?? e).slice(0, 120)}`; }
    }
    return json({ ok: true, saved: true, working, results, note: working ? undefined : `The model did not answer, so the app is using the keyword parser. ${diagnosis ?? ""}` });
  });
}
