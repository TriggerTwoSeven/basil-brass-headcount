"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";

type Reply = { seq: number; at: string; text: string; intent: string | null; source: string | null; effect: string | null; q: { text: string; status: "answered" | "needs_host" | "no_email" } | null };
type Guest = {
  guest_id: string; name: string; email: string; vip: boolean; phase: string; status: string; seats: number; plus_ones: number;
  dietary: { requirement: string; people: number }[]; reminders_sent: number; clarifications_sent: number; replies: Reply[];
};
type View = {
  event: { event_id: string; event_name: string; venue_capacity: number; host_email: string; reminder_gap_minutes: number; rsvp_window_minutes: number };
  status: "running" | "closed"; seconds_remaining: number; total_headcount: number; provisional: boolean; close_at: string; next_due_at: string | null;
  dietary: Record<string, number> | null; warnings: string[]; guests: Guest[];
};
type Mail = { id: string; kind: string; to: string; subject: string; body: string; status: string; error: string | null; guest_id: string | null; created_at: string };

const KIND: Record<string, string> = { invite: "Invitation", reminder: "Reminder", clarification: "Clarifying question", ack: "Acknowledgment", answer: "Answer to a question", waitlist: "Waitlist notice", final: "Final headcount", escalation: "VIP alert" };
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const mmss = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const mailStatus = (s: string) => (s === "logged" ? "recorded" : s);

function label(g: Guest, closed: boolean): { text: string; cls: string } {
  if (g.status === "ATTENDING") return { text: "Attending", cls: "ATTENDING" };
  if (g.status === "WAITLISTED") return { text: "Waitlisted", cls: "WAITLISTED" };
  if (g.status === "DECLINED") return { text: "Declined", cls: "DECLINED" };
  if (!closed && g.phase === "CLARIFYING") return { text: "Asked to clarify", cls: "WAITING" };
  return closed ? { text: "No reply", cls: "NO_REPLY" } : { text: "Waiting", cls: "WAITING" };
}
const FILTERS = [["all", "All"], ["ATTENDING", "Attending"], ["WAITING", "Waiting"], ["WAITLISTED", "Waitlisted"], ["DECLINED", "Declined"], ["NO_REPLY", "No reply"]] as const;

export default function EventPage() {
  const { id } = useParams<{ id: string }>();
  const [v, setV] = useState<View | null>(null);
  const [mails, setMails] = useState<Mail[]>([]);
  const [log, setLog] = useState<{ at: string; msg: string }[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [demo, setDemo] = useState(false);
  const [remaining, setRemaining] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<string>("all");
  const [guest, setGuest] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [held, setHeld] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const e = encodeURIComponent(id);
      const r = await fetch(`/api/events/${e}`, { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) { setErr(d.error ?? "We could not load this event."); return; }
      setErr(null); setV(d); setRemaining(d.seconds_remaining);
      const [m, l] = await Promise.all([fetch(`/api/events/${e}/outbox`, { cache: "no-store" }), fetch(`/api/events/${e}/log`, { cache: "no-store" })]);
      if (m.ok) setMails((await m.json()).emails);
      if (l.ok) setLog((await l.json()).log);
    } catch { /* keep the last good view */ }
  }, [id]);

  useEffect(() => { refresh(); const t = setInterval(refresh, 3000); return () => clearInterval(t); }, [refresh]);
  useEffect(() => { const t = setInterval(() => setRemaining((s) => Math.max(0, s - 1)), 1000); return () => clearInterval(t); }, []);
  useEffect(() => { fetch("/api/health").then((r) => r.json()).then((h) => setDemo(!!h.time_travel)).catch(() => {}); }, []);
  useEffect(() => { if (v && !guest) setGuest(v.guests[0]?.guest_id ?? ""); }, [v, guest]);

  const mailsBy = useMemo(() => {
    const m = new Map<string, Mail[]>();
    for (const x of mails) if (x.guest_id) m.set(x.guest_id, [...(m.get(x.guest_id) ?? []), x]);
    return m;
  }, [mails]);

  async function deliver() {
    setBusy(true); setSaid(null);
    try {
      const r = await fetch(`/api/events/${encodeURIComponent(id)}/replies`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guest_id: guest, text }) });
      const d = await r.json();
      if (r.ok) { setSaid(`${d.effect} Read as ${d.interpretation?.intent}${d.interpretation?.plus_ones ? ` with ${plural(d.interpretation.plus_ones, "plus-one")}` : ""} by ${d.interpretation?.source === "llm" ? d.interpretation?.provider : "the keyword reader"}.`); setText(""); }
      else setSaid(d.error ?? "That did not work.");
      refresh();
    } finally { setBusy(false); }
  }
  async function sendHeld() {
    setHeld("Sending…");
    const r = await fetch(`/api/events/${encodeURIComponent(id)}/resend`, { method: "POST" });
    const d = await r.json().catch(() => ({}));
    setHeld(!r.ok ? d.error ?? "That did not work." : d.sent > 0 ? `${d.sent} email${d.sent === 1 ? "" : "s"} sent.${d.still_blocked ? ` ${d.still_blocked} still blocked: add the address in Settings.` : ""}` : "Nothing was sent. Add the addresses to the allowlist in Settings first.");
    refresh();
  }
  async function skip(minutes: number) {
    await fetch(`/api/events/${encodeURIComponent(id)}/advance`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ minutes }) });
    refresh();
  }

  if (err && !v) return (<><a className="crumb" href="/">← Overview</a><div className="problem" style={{ marginTop: 14 }}><h1 className="dsp" style={{ fontSize: 56 }}>We could not find this event.</h1><p>{err}</p></div></>);
  if (!v) return <p className="quiet" style={{ marginTop: 60 }}><span className="spin" /> Loading…</p>;

  const closed = v.status === "closed";
  const cap = v.event.venue_capacity;
  const n = v.guests.length;
  const attendingGuests = v.guests.filter((g) => g.status === "ATTENDING").length;
  const plusOnes = v.total_headcount - attendingGuests;
  const waitlisted = v.guests.filter((g) => g.status === "WAITLISTED").length;
  const declined = v.guests.filter((g) => g.status === "DECLINED").length;
  const waiting = closed ? 0 : v.guests.filter((g) => g.phase === "AWAITING" || g.phase === "CLARIFYING").length;
  const noReply = closed ? v.guests.filter((g) => g.status === "NO_REPLY").length : 0;
  const replied = n - (closed ? noReply : waiting);
  const pct = Math.min(100, Math.round((v.total_headcount / cap) * 100));
  const reminders = v.guests.reduce((a, g) => a + g.reminders_sent, 0);
  const clars = v.guests.reduce((a, g) => a + g.clarifications_sent, 0);
  const failed = mails.filter((m) => m.status === "failed" || m.status === "bounced").length;
  const heldMails = mails.filter((m) => m.status === "logged" && (m.error ?? "").startsWith("Live mode"));
  const finalMail = mails.find((m) => m.kind === "final");
  const nextIn = v.next_due_at ? Math.max(0, Math.round((new Date(v.next_due_at).getTime() - new Date(v.close_at).getTime()) / 1000) + remaining) : null;
  const nextIsClose = v.next_due_at === v.close_at;
  const nameOf = (gid: string | null) => v.guests.find((g) => g.guest_id === gid)?.name ?? gid;

  const alerts: { text: string; action?: "held" }[] = [];
  for (const m of mails.filter((x) => x.kind === "escalation")) alerts.push({ text: `${nameOf(m.guest_id)} is a VIP and did not reply before the deadline. They are not counted. Whether to hold them a seat is your call.` });
  if (!closed) for (const g of v.guests.filter((x) => x.vip && (x.phase === "AWAITING" || x.phase === "CLARIFYING"))) alerts.push({ text: `${g.name} is a VIP and has not replied yet. If they are silent at the deadline you will be alerted straight away.` });
  for (const m of mails.filter((x) => x.status === "bounced")) alerts.push({ text: `${KIND[m.kind] ?? m.kind} to ${m.to} bounced: ${m.error ?? "the address could not be reached"}. Check that the address is right.` });
  const hardFailed = mails.filter((m) => m.status === "failed").length;
  if (hardFailed) alerts.push({ text: `${plural(hardFailed, "email")} could not be delivered. We keep retrying.` });
  if (heldMails.length) alerts.push({ text: `${plural(heldMails.length, "email")} ${heldMails.length === 1 ? "was" : "were"} recorded but not sent, because ${heldMails.length === 1 ? "that address is" : "those addresses are"} not on your allowlist: ${[...new Set(heldMails.map((m) => m.to))].join(", ")}. Add ${heldMails.length === 1 ? "it" : "them"} in Settings, then send.`, action: "held" });
  if (!closed)
    for (const g of v.guests) for (const r of g.replies)
      if (r.q && r.q.status !== "answered")
        alerts.push({ text: `${g.name} asked: “${r.q.text}”. ${r.q.status === "no_email" ? "They have declined, so we did not email them." : "We could not fully answer it."} Please reply to them yourself.` });
  for (const w of v.warnings) alerts.push({ text: w });

  // dietary summary: seated guests only, per requirement
  const diet: Record<string, number> = v.dietary ?? {};
  if (!v.dietary) for (const g of v.guests) if (g.status === "ATTENDING") for (const d of g.dietary) diet[d.requirement] = (diet[d.requirement] ?? 0) + Math.min(d.people, g.seats);

  const bucket = (g: Guest) => { const l = label(g, closed).cls; return l === "WAITING" ? "WAITING" : l; };
  const counts: Record<string, number> = { all: n };
  for (const g of v.guests) counts[bucket(g)] = (counts[bucket(g)] ?? 0) + 1;
  const shown = v.guests.filter((g) => (filter === "all" || bucket(g) === filter) && (!q || `${g.name} ${g.email} ${g.guest_id}`.toLowerCase().includes(q.toLowerCase())));

  return (
    <>
      <a className="crumb" href="/">← Overview</a>
      <div className="evhead rise">
        <div>
          <h1 className="dsp">{v.event.event_name}</h1>
          <div className="evmeta"><span className={`pill ${closed ? "" : "lime"}`}>{closed ? "Closed" : "Open"}</span><span>{v.event.event_id}</span><span>Report goes to {v.event.host_email}</span></div>
        </div>
        {closed && <a className="btn" href={`/api/events/${encodeURIComponent(id)}/report`}>Download the detailed report</a>}
      </div>

      <div className="bento">
        <section className="tile t-maroon c8 rise d1 herotall" aria-label="Headcount">
          {!closed ? <p className="clockline">Replies close in <b>{mmss(remaining)}</b></p> : <p className="clockline"><b>Final.</b> The window has closed.</p>}
          <div>
            <div className="bignum">{v.total_headcount}<small>of {cap} seats</small></div>
            <div className="meter" role="img" aria-label={`${v.total_headcount} of ${cap} seats filled`}><i style={{ width: `${pct}%` }} /></div>
            <p className="quiet" style={{ marginTop: 16, fontSize: 18 }}>{closed ? "That is the number the host has been sent." : v.total_headcount === 0 ? "Nobody has replied yet." : "Counted so far. It can change until replies close."}</p>
          </div>
        </section>
        <div className="c4 minis rise d2">
          <div className="tile t-lime mini"><b>{attendingGuests}</b><span>Guests attending</span></div>
          <div className="tile t-pink mini"><b>{plusOnes}</b><span>Plus-ones</span></div>
          <div className="tile t-brass mini"><b>{waitlisted}</b><span>On the waitlist</span></div>
          <div className="tile t-sage mini"><b>{closed ? noReply : waiting}</b><span>{closed ? "Did not reply" : "Still to reply"}</span></div>
          <div className="tile t-basil mini"><b>{declined}</b><span>Declined</span></div>
          <div className="tile t-paper mini"><b>{replied}<small style={{ fontSize: ".4em", opacity: .6 }}>/{n}</small></b><span>Replied ({Math.round((replied / n) * 100)}%)</span></div>
        </div>
      </div>

      <div className="bento">
        <section className="tile t-paper c8 rise d3">
          <h2 className="dsp">Guests <span>{shown.length} of {n}</span></h2>
          <div className="tools">
            <div className="chips" role="group" aria-label="Filter guests">
              {FILTERS.filter(([k]) => k === "all" || counts[k]).map(([k, l]) => (
                <button key={k} className={filter === k ? "on" : ""} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}<span>{counts[k] ?? 0}</span></button>
              ))}
            </div>
            {n > 8 && <input type="text" placeholder="Search guests" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search guests" />}
          </div>
          <div className="gh"><span>Guest</span><span>Status</span><span>Party</span><span>Dietary</span><span>Last reply</span><span /></div>
          <div>
            {shown.map((g) => {
              const s = label(g, closed);
              const diet2 = g.status === "ATTENDING" && g.dietary.length ? g.dietary.map((d) => d.requirement).join(", ") : "";
              const isOpen = open === g.guest_id;
              const sent = mailsBy.get(g.guest_id) ?? [];
              const lr = g.replies[g.replies.length - 1];
              return (
                <div key={g.guest_id} className={`g ${isOpen ? "open" : ""}`}>
                  <button aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : g.guest_id)}>
                    <span className="who"><b>{g.name}</b>{g.vip && <span className="vip">VIP</span>}<span className="em">{g.email}</span></span>
                    <span className={`st ${s.cls}`}>{s.text}</span>
                    <span className="seats seats-cell">{g.seats > 0 ? g.seats : ""}</span>
                    <span className="note">{diet2}</span>
                    <span className="cell-sm">{lr ? <>“{lr.text.length > 46 ? lr.text.slice(0, 46) + "…" : lr.text}”</> : "None"}</span>
                    <span className="chev" aria-hidden />
                  </button>
                  {isOpen && (
                    <div className="detail">
                      <div>
                        <h3>What they said</h3>
                        {g.replies.length === 0 && <p className="quiet">No reply yet.</p>}
                        {g.replies.map((r) => (
                          <div className="bubble" key={r.seq}>
                            <p>“{r.text}”</p>
                            <p className="how">{clock(r.at)} · {r.effect}</p>
                            {r.q && <p className="how" style={{ color: r.q.status === "answered" ? "var(--ok)" : "#8A4B00", fontWeight: 700 }}>Asked: “{r.q.text}”. {r.q.status === "answered" ? "We answered." : r.q.status === "no_email" ? "Not emailed (declined). Yours to answer." : "Yours to answer."}</p>}
                          </div>
                        ))}
                      </div>
                      <div>
                        <h3>What we sent them</h3>
                        <p className="how" style={{ color: "var(--maroon-2)", marginBottom: 8 }}>{g.reminders_sent} reminder{g.reminders_sent === 1 ? "" : "s"}{g.clarifications_sent ? `, ${g.clarifications_sent} clarifying question` : ""}</p>
                        <div className="sent">
                          {sent.map((m) => <div key={m.id}>{KIND[m.kind] ?? m.kind} <span>{clock(m.created_at)} · {mailStatus(m.status)}</span></div>)}
                          {sent.length === 0 && <span>Nothing yet.</span>}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
            {shown.length === 0 && <p className="quiet" style={{ padding: "18px 4px" }}>No guest matches.</p>}
          </div>
        </section>

        <div className="c4" style={{ display: "grid", gap: 14, alignContent: "start" }}>
          {alerts.length > 0 && (
            <section className="tile t-brass rise d3">
              <h2 className="dsp">Needs you <span>{alerts.length}</span></h2>
              <div className="attn">{alerts.map((a, i) => (
                <div key={i}>
                  <p>{a.text}</p>
                  {a.action === "held" && (
                    <div className="actions" style={{ marginTop: 10, gap: 14 }}>
                      <button className="btn dark sm" onClick={sendHeld}>Send held emails</button>
                      <a href="/settings" style={{ fontSize: 14, fontWeight: 700 }}>Open Settings</a>
                      {held && <span className="small" role="status">{held}</span>}
                    </div>
                  )}
                </div>
              ))}</div>
            </section>
          )}

          <section className="tile t-lime rise d3">
            <h2 className="dsp">Progress</h2>
            <div className="prow">
              <div><span>Invited</span><span className="n">{n}</span></div>
              <div><span>Reminders sent</span><span className="n">{reminders}</span></div>
              <div><span>Clarifying questions</span><span className="n">{clars}</span></div>
              <div><span>Emails{failed ? `, ${failed} failed` : ""}</span><span className="n">{mails.length}</span></div>
              <div><span>{closed ? "Report" : nextIsClose ? "Until the report" : "Until next reminder"}</span><span className="n" style={{ paddingInline: 14 }}>{closed ? "Sent" : nextIn !== null ? mmss(nextIn) : "-"}</span></div>
            </div>
          </section>

          <section className="tile t-sage rise d4">
            <h2 className="dsp">Dietary needs <span>seated guests</span></h2>
            {Object.keys(diet).length === 0 ? <p>None so far.</p> : Object.entries(diet).sort((a, b) => b[1] - a[1]).map(([k, c]) => <div className="rowline" key={k}><span>{k}</span><b>{c}</b></div>)}
          </section>

          <section className="tile t-paper rise d4">
            <h2 className="dsp">Timeline <span>{log.length} events</span></h2>
            <div className="tl">{log.slice().reverse().slice(0, 60).map((l, i) => <div key={i}><time>{clock(l.at)}</time><span>{l.msg}</span></div>)}</div>
          </section>

          {demo && (
            <section className="tile t-basil rise d4">
              <h2 className="dsp">Try it yourself</h2>
              <div style={{ display: "grid", gap: 12 }}>
                <p className="small quiet">A test setup: type what a guest might reply, or move the clock to see reminders and the final report.</p>
                <select value={guest} onChange={(e) => setGuest(e.target.value)} aria-label="Which guest">{v.guests.map((g) => <option key={g.guest_id} value={g.guest_id}>{g.name}</option>)}</select>
                <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Yes, will bring my wife, she is vegetarian" aria-label="Reply text" />
                <div><button className="btn sm" onClick={deliver} disabled={busy || !text.trim()}>{busy ? "Reading…" : closed ? "Send this late reply" : "Send this reply"}</button></div>
                {!closed && (
                  <div className="actions" style={{ gap: 8 }}>
                    <button className="btn soft sm" onClick={() => skip(5)}>+5 min</button>
                    <button className="btn soft sm" onClick={() => skip(15)}>+15 min</button>
                    <button className="btn soft sm" onClick={() => skip(Math.ceil(remaining / 60) + 1)}>Close now</button>
                  </div>
                )}
                {said && <p className="small" role="status" style={{ background: "var(--paper)", color: "var(--maroon)", borderRadius: 16, padding: "12px 16px" }}>{said}</p>}
              </div>
            </section>
          )}
        </div>
      </div>

      {closed && finalMail && (
        <div className="bento">
          <section className="tile t-maroon c12">
            <h2 className="dsp">The final headcount email</h2>
            <p className="mail-head" style={{ color: "var(--fg2)", marginBottom: 14 }}>To {finalMail.to} · {mailStatus(finalMail.status)}<br />Subject: {finalMail.subject}</p>
            <pre className="mail">{finalMail.body}</pre>
          </section>
        </div>
      )}

      <div className="bento">
        <section className="tile t-paper c12">
          <h2 className="dsp">Every email <span>{mails.length}</span></h2>
          {mails.slice().reverse().map((m) => (
            <details key={m.id} className="plain" style={{ padding: "10px 0", borderTop: "2px solid var(--sunk)" }}>
              <summary><b>{KIND[m.kind] ?? m.kind}</b> <span className="quiet">to {m.to} · {clock(m.created_at)} · </span><span className={`pill ${m.status === "sent" ? "lime" : m.status === "bounced" || m.status === "failed" ? "pink" : ""}`}>{mailStatus(m.status)}</span></summary>
              <p className="mail-head" style={{ marginTop: 10 }}>{m.subject}{m.error ? ` · ${m.error}` : ""}</p>
              <pre className="mail" style={{ marginTop: 8 }}>{m.body}</pre>
            </details>
          ))}
        </section>
      </div>
    </>
  );
}
