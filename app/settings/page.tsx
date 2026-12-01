"use client";
import { useCallback, useEffect, useState } from "react";

type Status = { configured: boolean; connected: boolean; email: string | null; connected_at: number | null; mail: { mode: "log" | "live"; allowlist: string[]; provider: string | null } };

export default function Settings() {
  const [st, setSt] = useState<Status | null>(null);
  const [origin, setOrigin] = useState("http://localhost:3100");
  const [cid, setCid] = useState("");
  const [secret, setSecret] = useState("");
  const [allow, setAllow] = useState("");
  const [note, setNote] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const d: Status = await fetch("/api/google/status", { cache: "no-store" }).then((r) => r.json());
    setSt(d); setAllow(d.mail.allowlist.join(", "));
  }, []);
  useEffect(() => {
    setOrigin(window.location.origin);
    const q = new URLSearchParams(window.location.search);
    if (q.get("connected")) setNote({ tone: "ok", text: "Google is connected." });
    if (q.get("error")) setNote({ tone: "bad", text: q.get("error")! });
    load();
  }, [load]);

  async function call(name: string, url: string, body?: unknown, okText?: string) {
    setBusy(name); setNote(null);
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setNote({ tone: "bad", text: d.error ?? "That did not work." });
      else setNote({ tone: "ok", text: okText ?? (d.to ? `Sent to ${d.to}. Check that inbox.` : "Done.") });
      await load();
      return r.ok ? d : null;
    } finally { setBusy(null); }
  }
  const live = st?.mail.mode === "live";

  return (
    <>
      <div className="evhead rise"><h1 className="dsp">Settings</h1></div>
      {note && <div className={note.tone === "ok" ? "tile t-lime" : "problem"} role="status" style={{ marginBottom: 14 }}><p style={{ fontWeight: 700 }}>{note.text}</p></div>}

      <div className="bento">
        <section className="tile t-basil c6 rise d1">
          <h2 className="dsp">Send from your Gmail <span><span className={`pill ${st?.connected ? "lime" : ""}`}>{st?.connected ? "Connected" : "Not connected"}</span></span></h2>
          {st?.connected ? (
            <div style={{ display: "grid", gap: 18 }}>
              <p>Emails go out from <b>{st.email}</b>, and replies to your events are read from its inbox.</p>
              <div className="actions">
                <button className="btn" onClick={() => call("test", "/api/google/test")} disabled={!!busy}>{busy === "test" ? "Sending…" : "Send myself a test email"}</button>
                <button className="btn soft" onClick={() => call("poll", "/api/google/poll", undefined, "Inbox checked.")} disabled={!!busy}>{busy === "poll" ? "Checking…" : "Check inbox now"}</button>
                <button className="link" onClick={() => call("off", "/api/google/disconnect", undefined, "Disconnected. Real sending is off.")} disabled={!!busy}>Disconnect</button>
              </div>
            </div>
          ) : (
            <div style={{ display: "grid", gap: 18 }}>
              <p className="quiet">Google asks you to approve access on its own page. We never see your password. You need a one-time Google Cloud OAuth client.</p>
              <ol style={{ margin: 0, paddingLeft: 20, display: "grid", gap: 8 }} className="small">
                <li>Create a project in <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud</a>, then enable the <a href="https://console.cloud.google.com/apis/library/gmail.googleapis.com" target="_blank" rel="noreferrer">Gmail API</a>.</li>
                <li>Set up the consent screen under <a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noreferrer">Google Auth Platform</a>, and add your Gmail as a test user.</li>
                <li>Under <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noreferrer">Clients</a>, create a Web application client with this redirect URI:<br /><b>{origin}/api/google/callback</b></li>
                <li>Paste the client ID and secret below.</li>
              </ol>
              {!st?.configured ? (
                <div style={{ display: "grid", gap: 10 }}>
                  <input type="text" placeholder="Client ID (ends with .apps.googleusercontent.com)" value={cid} onChange={(e) => setCid(e.target.value)} aria-label="Client ID" />
                  <input type="password" autoComplete="off" placeholder="Client secret" value={secret} onChange={(e) => setSecret(e.target.value)} aria-label="Client secret" />
                  <div><button className="btn" onClick={async () => { const d = await call("client", "/api/settings/google-client", { client_id: cid, client_secret: secret }, "Saved. Now press Connect Google."); if (d) { setCid(""); setSecret(""); } }} disabled={!!busy || cid.length < 20 || secret.length < 12}>{busy === "client" ? "Saving…" : "Save"}</button></div>
                </div>
              ) : (
                <div className="actions"><a className="btn" href="/api/google/connect">Connect Google</a><span className="small quiet">Client saved.</span></div>
              )}
            </div>
          )}
        </section>

        <section className="tile t-pink c6 rise d2">
          <h2 className="dsp">Real sending <span><span className={`pill ${live ? "lime" : "paper"}`}>{live ? "Live" : "Recorded only"}</span></span></h2>
          <div style={{ display: "grid", gap: 16 }}>
            <p>{live ? "Invitations, reminders and reports are really sent, but only to the addresses below and to your own address. Everyone else is recorded, not emailed." : "Nothing is emailed. Every message is recorded in the event so you can read it. Turn sending on when you are ready."}</p>
            <div>
              <label className="small" htmlFor="allow" style={{ fontWeight: 700 }}>Addresses allowed to receive real email (emails or @domains, comma separated)</label>
              <textarea id="allow" value={allow} onChange={(e) => setAllow(e.target.value)} placeholder={st?.email ? `${st.email} is always allowed` : "name@example.com, @yourcompany.com"} style={{ marginTop: 8 }} />
            </div>
            <div className="actions">
              {!live ? (
                <button className="btn dark" disabled={!!busy || !st?.connected} onClick={() => call("live", "/api/settings/mail", { mode: "live", allowlist: allow }, "Real sending is on.")}>{busy === "live" ? "Turning on…" : "Turn real sending on"}</button>
              ) : (
                <>
                  <button className="btn soft" disabled={!!busy} onClick={() => call("save", "/api/settings/mail", { mode: "live", allowlist: allow }, "Allowlist saved.")}>Save allowlist</button>
                  <button className="btn dark" disabled={!!busy} onClick={() => call("off2", "/api/settings/mail", { mode: "log", allowlist: allow }, "Real sending is off.")}>Turn real sending off</button>
                </>
              )}
              {!st?.connected && <span className="small">Connect Google first.</span>}
            </div>
            <p className="small" style={{ opacity: .8 }}>Test addresses (example.com and similar) are never emailed, even when sending is on.</p>
          </div>
        </section>
      </div>

      <div className="bento">
        <section className="tile t-lime c12 rise d3" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 18, flexWrap: "wrap" }}>
          <div><h2 className="dsp" style={{ marginBottom: 6 }}>Reading replies with AI</h2><p>Guest replies are read by Gemini or Claude, with a built-in keyword reader as backup.</p></div>
          <a className="btn dark" href="/setup">Manage AI key</a>
        </section>
      </div>
    </>
  );
}
