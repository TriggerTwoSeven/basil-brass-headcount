"use client";
import { useEffect, useState } from "react";

type Res = { working: boolean; note?: string; results: { text: string; intent: string; plus_ones: number; dietary: { requirement: string; people: number }[]; source: string; provider: string | null }[] };

export default function Setup() {
  const [provider, setProvider] = useState<"gemini" | "anthropic">("gemini");
  const [key, setKey] = useState("");
  const [model, setModel] = useState("gemini-3.5-flash");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<Res | null>(null);
  const [hasKey, setHasKey] = useState(false);
  useEffect(() => { fetch("/api/dev/llm-key").then((r) => r.json()).then((d) => setHasKey(!!d.has_key)).catch(() => {}); }, []);

  async function save() {
    setBusy(true); setErr(null); setRes(null);
    try {
      const r = await fetch("/api/dev/llm-key", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider, key, model }) });
      const d = await r.json();
      if (!r.ok) setErr(d.error ?? "Could not save the key."); else { setRes(d); setKey(""); setHasKey(true); }
    } catch { setErr("Could not reach the server."); } finally { setBusy(false); }
  }

  return (
    <>
      <div className="evhead rise"><h1 className="dsp">Connect your AI key</h1></div>
      <div className="bento">
        <section className="tile t-basil c7 rise d1">
          <p className="quiet" style={{ marginBottom: 20, fontSize: 18 }}>Paste it once. It stays on this computer, is used straight away, and is never shown again.</p>
          <div style={{ display: "grid", gap: 12 }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <select value={provider} onChange={(e) => { const p = e.target.value as "gemini" | "anthropic"; setProvider(p); setModel(p === "gemini" ? "gemini-3.5-flash" : "claude-haiku-5-5"); }} aria-label="Provider">
                <option value="gemini">Google Gemini</option><option value="anthropic">Anthropic Claude</option>
              </select>
              <input type="text" value={model} onChange={(e) => setModel(e.target.value)} aria-label="Model" />
            </div>
            <input type="password" autoComplete="off" placeholder="Paste your API key" value={key} onChange={(e) => setKey(e.target.value)} aria-label="API key" />
            <div className="actions">
              <button className="btn" onClick={save} disabled={busy || key.trim().length < 20}>{busy ? "Testing…" : "Save and test"}</button>
              {hasKey && provider === "gemini" && <button className="link" onClick={save} disabled={busy || key.trim().length > 0}>Test the saved key again</button>}
            </div>
            {provider === "gemini" && <p className="small quiet">Get a key at <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">aistudio.google.com/apikey</a>.</p>}
          </div>
        </section>
        {err && <div className="problem c5" role="alert"><p>{err}</p></div>}
        {res && (
          <section className={`tile ${res.working ? "t-lime" : "t-pink"} c5 rise`}>
            <h2 className="dsp" style={{ fontSize: 34 }}>{res.working ? "It works." : "Saved, but no answer."}</h2>
            {res.note && <p style={{ marginBottom: 12 }}>{res.note}</p>}
            <div className="prow light">{res.results.map((r, i) => (
              <div key={i} style={{ borderRadius: 22, alignItems: "flex-start", flexDirection: "column", gap: 4, padding: "12px 18px" }}>
                <b>“{r.text}”</b>
                <span className="small" style={{ opacity: .8 }}>Read as {r.intent}{r.plus_ones ? `, ${r.plus_ones} plus-one${r.plus_ones > 1 ? "s" : ""}` : ""}{r.dietary.length ? `, ${r.dietary.map((d) => d.requirement).join(", ")}` : ""} by {r.source === "llm" ? r.provider : "the keyword reader"}</span>
              </div>
            ))}</div>
            <p style={{ marginTop: 16 }}><a href="/">Back to events</a></p>
          </section>
        )}
      </div>
    </>
  );
}
