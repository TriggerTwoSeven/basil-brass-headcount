"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Row = {
  event_id: string; event_name: string; status: "running" | "closed"; capacity: number; guests: number; vips: number;
  attending_guests: number; plus_ones: number; headcount: number; waitlisted: number; declined: number; pending: number; no_reply: number; replied: number;
  vip_pending: number; escalations: number; failed_emails: number; reminders_sent: number; emails: number;
  seconds_remaining: number; next_action_in: number | null; next_is_close: boolean; close_at: string; last_activity_at: number;
};
type Feed = { at: string; event_id: string; event_name: string; msg: string };
type Attn = { event_id: string; event_name: string; text: string; kind: string };
type Preview = {
  event: { event_id: string; event_name: string; venue_capacity: number; host_email: string; reminder_gap_minutes: number; rsvp_window_minutes: number };
  guests: { guest_id: string; name: string; email: string; vip: boolean }[]; warnings: string[];
};
type Stage = "idle" | "checking" | "ready" | "problem" | "starting";
type Conn = { connected: boolean; email: string | null; mail: { mode: string; allowlist: string[] } } | null;

const SAMPLE_GUESTS = [
  ["G001", "Neha Joshi", "neha.joshi@example.com", "Yes"], ["G002", "Arjun Rao", "arjun.rao@example.com", "No"],
  ["G003", "Meera Kulkarni", "meera.k@example.com", "No"], ["G004", "Rohan Desai", "rohan.d@example.com", "Yes"],
  ["G005", "Isha Patil", "isha.p@example.com", "No"], ["G006", "Kabir Shah", "kabir.s@example.com", "No"],
  ["G007", "Tara Nair", "tara.n@example.com", "No"],
].map(([guest_id, name, email, vip]) => ({ guest_id, name, email, vip }));
const TEST_FILES: [string, string][] = [
  ["02_dinner_full_15_guests_cap12", "15 guests, 3 VIPs, 12 seats"], ["12_small_demo_6_guests_cap4", "6 guests, 4 seats, 3-minute window"],
  ["03_missing_guests_sheet", "No Guests sheet"], ["04_missing_event_sheet", "No Event sheet"], ["05_empty_guest_list", "Empty guest list"],
  ["06_guest_with_no_email", "Guest without an email"], ["07_event_with_no_host_email", "No host email"], ["08_duplicate_guest_id", "Duplicate guest ID"],
  ["09_invalid_capacity", "Invalid venue capacity"], ["10_bad_email_and_zero_reminder_gap", "Bad email, zero reminder gap"], ["11_not_really_excel", "Not an Excel file"],
];

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const mmss = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export default function Overview() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [feed, setFeed] = useState<Feed[]>([]);
  const [attn, setAttn] = useState<Attn[]>([]);
  const [conn, setConn] = useState<Conn>(null);
  const [llm, setLlm] = useState<string>("");
  const [fetchedAt, setFetchedAt] = useState(Date.now());
  const [, setTick] = useState(0);
  const [filter, setFilter] = useState("all");
  const [local, setLocal] = useState(false);
  useEffect(() => { setLocal(["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)); }, []);

  const [stage, setStage] = useState<Stage>("idle");
  const [mode, setMode] = useState<"file" | "type">("file");
  const [form, setForm] = useState({ name: "", capacity: "20", host: "", gap: "15", window: "60", guests: "" });
  const [formErr, setFormErr] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [hostNotified, setHostNotified] = useState(false);
  const [over, setOver] = useState(false);
  const fileRef = useRef<File | null>(null);
  const jsonRef = useRef<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const [e, a] = await Promise.all([fetch("/api/events", { cache: "no-store" }), fetch("/api/activity", { cache: "no-store" })]);
      if (e.ok) { setRows((await e.json()).events); setFetchedAt(Date.now()); }
      if (a.ok) { const d = await a.json(); setFeed(d.feed); setAttn(d.attention); }
    } catch { /* keep the last good data */ }
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, [load]);
  useEffect(() => { const t = setInterval(() => setTick((x) => x + 1), 1000); return () => clearInterval(t); }, []);
  useEffect(() => {
    const go = () => { fetch("/api/google/status").then((r) => r.json()).then(setConn).catch(() => {}); fetch("/api/health").then((r) => r.json()).then((h) => setLlm(h.llm)).catch(() => {}); };
    go(); const t = setInterval(go, 15000); return () => clearInterval(t);
  }, []);

  useEffect(() => { if (conn?.email) setForm((f) => (f.host ? f : { ...f, host: conn.email! })); }, [conn]);

  const elapsed = Math.floor((Date.now() - fetchedAt) / 1000);
  const left = (r: Row) => Math.max(0, r.seconds_remaining - elapsed);
  const nextIn = (r: Row) => (r.next_action_in === null ? null : Math.max(0, r.next_action_in - elapsed));

  async function check(body: BodyInit, headers?: Record<string, string>) {
    setStage("checking"); setErrors([]); setPreview(null);
    try {
      const res = await fetch("/api/events?dry_run=1", { method: "POST", body, headers });
      const d = await res.json().catch(() => null);
      if (res.ok && d?.ok) { setPreview(d); setStage("ready"); }
      else { setErrors(d?.errors ?? [d?.error ?? "We could not read that file."]); setHostNotified(!!d?.host_notified); setStage("problem"); }
    } catch { setErrors(["We could not reach the server."]); setStage("problem"); }
  }
  function pick(f: File | null | undefined) {
    if (!f) return;
    fileRef.current = f; jsonRef.current = null;
    const fd = new FormData(); fd.append("file", f); check(fd);
  }
  function sample() {
    const id = "DEMO-" + Math.random().toString(36).slice(2, 6).toUpperCase();
    const body = JSON.stringify({ event: { event_id: id, event_name: "Annual Client Dinner (sample)", venue_capacity: 6, host_email: "host@example.com", reminder_gap_minutes: 15, rsvp_window_minutes: 45 }, guests: SAMPLE_GUESTS });
    fileRef.current = null; jsonRef.current = body; check(body, { "content-type": "application/json" });
  }
  async function start() {
    setStage("starting");
    try {
      let res: Response;
      if (jsonRef.current) res = await fetch("/api/events", { method: "POST", headers: { "content-type": "application/json" }, body: jsonRef.current });
      else { const fd = new FormData(); fd.append("file", fileRef.current!); res = await fetch("/api/events", { method: "POST", body: fd }); }
      const d = await res.json().catch(() => null);
      if (res.ok && d?.ok) { reset(); load(); return; }
      setErrors(d?.errors ?? [d?.error ?? "Could not start the event."]); setHostNotified(!!d?.host_notified); setStage("problem");
    } catch { setErrors(["We could not reach the server."]); setStage("problem"); }
  }
  /** One guest per line: "email", "Name, email", "Name <email>", optionally ending in ", VIP". */
  function parseGuests(text: string) {
    const out: { guest_id: string; name: string; email: string; vip: string }[] = [];
    const bad: string[] = [];
    text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).forEach((line) => {
      const vip = /[,;\s]\s*vip\s*$/i.test(line);
      const l = line.replace(/[,;\s]\s*vip\s*$/i, "").trim();
      const em = l.match(/[^\s<>,;"']+@[^\s<>,;"']+\.[^\s<>,;"']+/);
      if (!em) { bad.push(line); return; }
      const email = em[0];
      let name = l.replace(email, "").replace(/[<>,;"']/g, " ").replace(/\s+/g, " ").trim();
      if (!name) name = email.split("@")[0].replace(/[._+\-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
      out.push({ guest_id: `G${String(out.length + 1).padStart(3, "0")}`, name, email, vip: vip ? "Yes" : "No" });
    });
    return { guests: out, bad };
  }
  function nextEventId() {
    const nums = (rows ?? []).map((r) => /^EV-(\d+)$/i.exec(r.event_id)).filter(Boolean).map((m) => parseInt(m![1], 10));
    return "EV-" + String((nums.length ? Math.max(...nums) : 0) + 1).padStart(2, "0");
  }
  function previewTyped() {
    setFormErr(null);
    const { guests, bad } = parseGuests(form.guests);
    if (!form.name.trim()) return setFormErr("Give the event a name.");
    if (!form.host.trim()) return setFormErr("Add the host email, the person who gets the final headcount.");
    if (guests.length === 0) return setFormErr("Add at least one guest, one per line.");
    if (bad.length) return setFormErr(`No email address found in: "${bad[0]}"${bad.length > 1 ? ` and ${bad.length - 1} more line(s)` : ""}.`);
    const body = JSON.stringify({
      event: { event_id: nextEventId(), event_name: form.name.trim(), venue_capacity: form.capacity, host_email: form.host.trim(), reminder_gap_minutes: form.gap, rsvp_window_minutes: form.window },
      guests,
    });
    fileRef.current = null; jsonRef.current = body; check(body, { "content-type": "application/json" });
  }
  const reset = () => { setStage("idle"); setPreview(null); setErrors([]); fileRef.current = null; jsonRef.current = null; if (input.current) input.current.value = ""; };

  const all = rows ?? [];
  const open = all.filter((r) => r.status === "running");
  const kpi = useMemo(() => ({
    open: open.length,
    seats: open.reduce((a, r) => a + r.headcount, 0), cap: open.reduce((a, r) => a + r.capacity, 0),
    waiting: open.reduce((a, r) => a + r.pending, 0),
    vips: open.reduce((a, r) => a + r.vip_pending, 0),
    attn: attn.length,
  }), [open, attn]);
  const shown = feed.filter((f) => filter === "all" || f.event_id === filter).slice(0, 40);
  const p = preview;

  return (
    <>
      <div className="bento">
        <section className="tile t-maroon c7 r2 hero-tile rise">
          <h1 className="dsp hero-h">Know exactly who is coming.</h1>
          <div style={{ display: "grid", gap: 24 }}>
            <p className="hero-p">Upload your guest list. We invite everyone, chase the quiet ones, read every reply, and send the host one final headcount.</p>
            <div className="actions"><a className="btn" href="#add">Add an event →</a><span className="pill paper">{open.length} open now</span></div>
          </div>
        </section>
        <div className="tile t-lime c2 kpi-t rise d1"><b>{kpi.open}</b><span>Events open</span></div>
        <div className="tile t-pink c3 kpi-t rise d2"><b>{kpi.waiting}</b><div><span>Guests yet to reply</span>{kpi.vips > 0 && <div><i className="pillnote">{kpi.vips} of them VIP</i></div>}</div></div>
        <div className="tile t-basil c3 kpi-t rise d2"><b>{kpi.seats}<small>/ {kpi.cap}</small></b><span>Seats filled in open events</span></div>
        <div className="tile t-brass c2 kpi-t rise d3"><b>{kpi.attn}</b><span>Things that need you</span></div>
      </div>

      <div className="bento">
        <section className="tile t-maroon c8 rise d2">
          <h2 className="dsp">Events <span>{all.length} in total</span></h2>
          {rows === null && <p className="quiet">Loading…</p>}
          {rows !== null && all.length === 0 && (
            <div className="card"><p className="nm">No events yet</p><p className="quiet">Add one on the right. Drop an Excel file, type the guests in, or try sample data.</p></div>
          )}
          <div className="cards">
            {all.map((r) => {
              const run = r.status === "running";
              const pct = Math.min(100, Math.round((r.headcount / r.capacity) * 100));
              const ni = nextIn(r);
              const open2 = run ? r.pending : r.no_reply;
              return (
                <a key={r.event_id} className={`card ${run ? "" : "closed"}`} href={`/events/${encodeURIComponent(r.event_id)}`}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <span className={`pill ${run ? "lime" : ""}`}>{run ? `Open · ${mmss(left(r))}` : "Closed"}</span>
                    <span className="id">{r.event_id}</span>
                  </div>
                  <div><p className="nm">{r.event_name}</p><p className="id">{plural(r.guests, "guest")}{r.vips ? `, ${r.vips} VIP` : ""}</p></div>
                  <div>
                    <div className="seatline"><b>{r.headcount}</b><span>of {r.capacity} seats</span></div>
                    <div className="bar" style={{ marginTop: 8 }}><i style={{ width: `${pct}%` }} /></div>
                  </div>
                  <div className="chipsrow">
                    <span className={`pill ${r.attending_guests ? "lime" : ""}`}>{r.attending_guests} going</span>
                    <span className={`pill ${open2 ? "brass" : ""}`}>{open2} {run ? "waiting" : "no reply"}</span>
                    <span className={`pill ${r.waitlisted ? "pink" : ""}`}>{r.waitlisted} waitlist</span>
                    <span className="pill">{r.declined} declined</span>
                  </div>
                  <div>
                    {run && ni !== null && <p className="id">{r.next_is_close ? "Report" : "Next reminder"} in {mmss(ni)}</p>}
                    {!run && <p className="id">Report sent</p>}
                    {r.escalations > 0 && <p className="flag">VIP alert</p>}
                    {run && r.vip_pending > 0 && <p className="flag">{r.vip_pending} VIP waiting</p>}
                    {r.failed_emails > 0 && <p className="flag bad">{r.failed_emails} email{r.failed_emails === 1 ? "" : "s"} failed</p>}
                  </div>
                  <span className="btn sm" style={{ justifySelf: "start" }}>Open event →</span>
                </a>
              );
            })}
          </div>
        </section>

        <div className="c4" style={{ display: "grid", gap: 14, alignContent: "start" }}>
        <section id="add" className={`tile t-pink rise d3`} style={over ? { outline: "3px dashed var(--maroon)", outlineOffset: -10 } : undefined}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); pick(e.dataTransfer.files?.[0]); }}>
          <h2 className="dsp">Add an event</h2>
          <div style={{ display: "grid", gap: 14 }}>
            {(stage === "idle" || stage === "checking") && (
              <>
                <div className="chips" role="tablist" aria-label="How to add guests">
                  <button role="tab" aria-selected={mode === "file"} className={mode === "file" ? "on" : ""} onClick={() => setMode("file")}>Excel file</button>
                  <button role="tab" aria-selected={mode === "type"} className={mode === "type" ? "on" : ""} onClick={() => setMode("type")}>Type it in</button>
                </div>
                {mode === "file" ? (
                  <>
                    <p className="dsp mixed" style={{ fontSize: 40 }}>{stage === "checking" ? <><span className="spin" /> Checking…</> : "Drop an Excel file here."}</p>
                    <div className="actions">
                      <button className="btn" onClick={() => input.current?.click()} disabled={stage === "checking"}>Choose file</button>
                      <button className="link" onClick={sample} disabled={stage === "checking"}>or try sample data</button>
                    </div>
                    <p className="small">Need the format? <a href="/BasilBrass_Input_Template.xlsx">Download the template</a>.</p>
                  </>
                ) : (
                  <div style={{ display: "grid", gap: 10 }}>
                    <input type="text" placeholder="Event name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} aria-label="Event name" />
                    <input type="text" placeholder="Host email (gets the final headcount)" value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} aria-label="Host email" />
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
                      <label className="small">Seats<input type="text" inputMode="numeric" value={form.capacity} onChange={(e) => setForm({ ...form, capacity: e.target.value })} aria-label="Seats" /></label>
                      <label className="small">Reply (min)<input type="text" inputMode="numeric" value={form.window} onChange={(e) => setForm({ ...form, window: e.target.value })} aria-label="Minutes to reply" /></label>
                      <label className="small">Nudge (min)<input type="text" inputMode="numeric" value={form.gap} onChange={(e) => setForm({ ...form, gap: e.target.value })} aria-label="Reminder gap in minutes" /></label>
                    </div>
                    <textarea value={form.guests} onChange={(e) => setForm({ ...form, guests: e.target.value })} aria-label="Guests, one per line" style={{ minHeight: 120 }}
                      placeholder={"One guest per line:\nasha@company.com\nRavi Kumar, ravi@company.com\nMeera Shah, meera@company.com, VIP"} />
                    {formErr && <p className="small" role="alert" style={{ fontWeight: 700 }}>{formErr}</p>}
                    <div className="actions"><button className="btn dark" onClick={previewTyped} disabled={stage === "checking"}>{stage === "checking" ? "Checking…" : "Review"}</button></div>
                  </div>
                )}
              </>
            )}
            {(stage === "ready" || stage === "starting") && p && (
              <div style={{ display: "grid", gap: 14 }}>
                <p className="dsp" style={{ fontSize: 44 }}>{p.event.event_name}</p>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, auto)", gap: "4px 18px", justifyContent: "start" }}>
                  {([[p.event.venue_capacity, "seats"], [p.guests.length, "guests"], [p.event.rsvp_window_minutes, "min to reply"], [p.event.reminder_gap_minutes, "min nudge"]] as [number, string][]).map(([n, l]) => (
                    <div key={l}><b className="dsp" style={{ fontSize: 40, display: "block" }}>{n}</b><span className="small">{l}</span></div>
                  ))}
                </div>
                <p className="small">The final headcount goes to {p.event.host_email}. Nobody is emailed until you press send.</p>
                {p.warnings.map((w, i) => <p key={i} className="small" style={{ fontWeight: 700 }}>⚠ {w}</p>)}
                <div className="actions">
                  <button className="btn dark" onClick={start} disabled={stage === "starting"}>{stage === "starting" ? "Sending…" : `Send ${plural(p.guests.length, "invitation")}`}</button>
                  <button className="link" onClick={reset}>Cancel</button>
                </div>
              </div>
            )}
            {stage === "problem" && (
              <div role="alert" style={{ display: "grid", gap: 10 }}>
                <p className="dsp" style={{ fontSize: 40 }}>This file needs a fix.</p>
                <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>{errors.map((e, i) => <li key={i} className="small">{e}</li>)}</ul>
                <p className="small">Nothing was sent to any guest. {hostNotified ? "The host has been emailed this list." : "The host could not be emailed (no valid host email in the file)."}</p>
                <div><button className="btn dark sm" onClick={reset}>Try another file</button></div>
              </div>
            )}
            <input ref={input} type="file" accept=".xlsx" hidden aria-label="Excel file" onChange={(e) => pick(e.target.files?.[0])} />
            <details className="plain"><summary>Test files</summary>
              <div className="list">{TEST_FILES.map(([f, d]) => <div key={f}><a href={`/test-data/${f}.xlsx`}>{f.replace(/^\d+_/, "").replace(/_/g, " ")}</a><br /><span className="small" style={{ opacity: .75 }}>{d}</span></div>)}</div>
            </details>
          </div>
        </section>
        <section className="tile t-brass rise d4">
          <h2 className="dsp">Needs you <span>{attn.length}</span></h2>
          {attn.length === 0 ? <p>Nothing right now.</p> : (
            <div className="attn">{attn.map((a, i) => (
              <div key={i}><a href={`/events/${encodeURIComponent(a.event_id)}`}>{a.event_name}</a><p>{a.text}</p></div>
            ))}</div>
          )}
        </section>

        </div>
      </div>

      <div className="bento">
        <section className="tile t-sage c8 rise d3">
          <h2 className="dsp">Live activity
            <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter activity" style={{ width: "auto", padding: "8px 14px", fontSize: 14, borderRadius: 999 }}>
              <option value="all">All events</option>{all.map((r) => <option key={r.event_id} value={r.event_id}>{r.event_id}</option>)}
            </select>
          </h2>
          {shown.length === 0 ? <p>Nothing yet. Activity appears here as invitations go out and replies arrive.</p> : (
            <div className="feed">{shown.map((f, i) => (
              <a key={i} href={`/events/${encodeURIComponent(f.event_id)}`}><span className="e">{f.event_id}</span><span>{f.msg}</span><span className="t">{clock(f.at)}</span></a>
            ))}</div>
          )}
        </section>

        <section className="tile t-basil c4 rise d4">
          <h2 className="dsp">Connections</h2>
          <div className="prow light conn">
            <div><span>Gmail</span><span className={`pill ${conn?.connected ? "lime" : ""}`}>{conn?.connected ? "Connected" : "Not connected"}</span></div>
            <div><span>Sending</span><span className={`pill ${conn?.mail.mode === "live" ? "lime" : ""}`}>{conn?.mail.mode === "live" ? "Live" : "Recorded only"}</span></div>
            <div><span>Reading replies</span><span className="pill">{llm === "keyword-fallback" ? "Keywords" : llm ? `${llm[0].toUpperCase()}${llm.slice(1)}` : "…"}</span></div>
            {conn?.connected && <div style={{ paddingRight: 16 }}><span className="small" style={{ opacity: .8 }}>{conn.email}</span></div>}
          </div>
          {local && <div style={{ marginTop: 18 }}><a className="btn sm" href="/settings">Manage</a></div>}
        </section>
      </div>
    </>
  );
}
