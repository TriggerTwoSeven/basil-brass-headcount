import { after } from "next/server";
import { handle, json } from "@/lib/http";
import { kickLoop } from "@/lib/scheduler";
import { createEvent, domainWarnings, existingEventWarning, listEvents, tickAll } from "@/lib/service";
import { validate, type RawInput } from "@/lib/validate";
import { MAX_FILE_BYTES, rawFromJson, readWorkbook } from "@/lib/validate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Start an event. Accepts any of:
 *  - multipart/form-data with the .xlsx in a "file" field
 *  - the raw .xlsx bytes as the request body
 *  - application/json: { "event": {...}, "guests": [...] }
 */
export async function POST(req: Request) {
  return handle(async () => {
    const dry = new URL(req.url).searchParams.get("dry_run") === "1";
    const finish = async (raw: RawInput | null, pre?: string[]) => {
      if (dry && raw && !pre?.length) {
        const v = validate(raw);
        if (v.ok) return json({ ok: true, dry_run: true, event: v.event, guests: v.guests, warnings: [...v.warnings, ...(await existingEventWarning(v.event.event_id)), ...(await domainWarnings([...v.guests.map((g) => g.email), v.event.host_email]))] });
        // an invalid file is reported to the host straight away, exactly as on a real upload
      }
      const r = await createEvent(raw, pre);
      if (r.ok) after(() => kickLoop(new URL(req.url).origin)); // keep reminders and closing on schedule with nobody watching
      return json(r, r.ok ? 201 : r.status);
    };
    const ct = (req.headers.get("content-type") ?? "").toLowerCase();
    if (ct.includes("application/json")) {
      let body: any;
      try { body = await req.json(); } catch { return json({ ok: false, errors: ["Request body is not valid JSON."], host_notified: false }, 400); }
      const raw = rawFromJson(body);
      return finish(raw, raw ? undefined : ["Send JSON like {event:{...}, guests:[...]} or upload the .xlsx file."]);
    } else {
      let buf: Buffer | null = null;
      if (ct.includes("multipart/form-data")) {
        let form: FormData;
        try { form = await req.formData(); } catch { return json({ ok: false, errors: ["Could not read the upload."], host_notified: false }, 400); }
        const f = form.get("file") ?? [...form.values()].find((v) => typeof v !== "string");
        if (f && typeof f !== "string") {
          if (f.size > MAX_FILE_BYTES) return json({ ok: false, errors: ["The file is too large (limit 2 MB)."], host_notified: false }, 400);
          buf = Buffer.from(await f.arrayBuffer());
        }
      } else {
        const ab = await req.arrayBuffer();
        if (ab.byteLength > MAX_FILE_BYTES) return json({ ok: false, errors: ["The file is too large (limit 2 MB)."], host_notified: false }, 400);
        buf = Buffer.from(ab);
      }
      if (!buf) return json({ ok: false, errors: ["No file was uploaded. Choose the .xlsx template and try again."], host_notified: false }, 400);
      const { raw, errors } = await readWorkbook(buf);
      return finish(raw ?? null, errors);
    }
  });
}

export async function GET(req: Request) {
  // listing also moves every running event forward (reminders, closing, inbox), so the dashboard is always current
  return handle(async () => { await tickAll(); after(() => kickLoop(new URL(req.url).origin)); return json({ events: await listEvents() }); });
}
