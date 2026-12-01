import { randomBytes } from "crypto";
import { getStore } from "./store";

/**
 * Google OAuth (authorization-code flow, offline access) + Gmail API.
 * The user's own mailbox sends the emails and receives the replies.
 * Tokens live in the app's store (git-ignored .data/ locally, your database in production).
 * Nothing here is ever sent to the browser except the connected address.
 */
export const SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.send", // send as the user
  "https://www.googleapis.com/auth/gmail.readonly", // read replies to the event threads
];
const KEY = "global:google";

export interface GoogleTokens {
  refresh_token: string;
  access_token?: string;
  expires_at?: number;
  email: string;
  connected_at: number;
}

export const googleConfigured = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
export const redirectUri = (origin: string) => `${origin}/api/google/callback`;
export const newState = () => randomBytes(24).toString("base64url");

export function authUrl(origin: string, state: string): string {
  const p = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri(origin),
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline", // gives us a refresh token
    prompt: "consent", // so a refresh token is issued every time
    include_granted_scopes: "true",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

async function loadTokens(): Promise<{ version: number; data: GoogleTokens } | null> {
  const t = await getStore().get<GoogleTokens>(KEY);
  return t && t.data.refresh_token ? t : null; // a blank record means "disconnected"
}
async function saveTokens(t: GoogleTokens) {
  const store = getStore();
  for (let i = 0; i < 5; i++) {
    const cur = await store.get<GoogleTokens>(KEY);
    if (await store.put(KEY, t, cur?.version ?? null)) return;
  }
  throw new Error("Could not save Google tokens");
}

export async function googleStatus(): Promise<{ configured: boolean; connected: boolean; email: string | null; connected_at: number | null }> {
  const t = await loadTokens();
  return { configured: googleConfigured(), connected: !!t, email: t?.data.email ?? null, connected_at: t?.data.connected_at ?? null };
}

export async function disconnectGoogle() {
  const t = await loadTokens();
  if (!t) return;
  // best effort: tell Google to revoke the grant, then forget it either way
  try { await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(t.data.refresh_token)}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" } }); } catch {}
  const store = getStore();
  // there is no delete in the store interface; overwrite with an empty marker
  await store.put(KEY, { refresh_token: "", email: "", connected_at: 0 } as GoogleTokens, t.version);
}

async function tokenCall(params: Record<string, string>) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID!, client_secret: process.env.GOOGLE_CLIENT_SECRET!, ...params }),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google token error (${res.status}): ${data.error_description ?? data.error ?? "unknown"}`);
  return data;
}

function emailFromIdToken(idToken: string): string {
  try {
    const payload = JSON.parse(Buffer.from(idToken.split(".")[1], "base64url").toString("utf8"));
    return String(payload.email ?? "");
  } catch { return ""; }
}

/** Finish the OAuth flow: swap the one-time code for tokens and remember who connected. */
export async function connectWithCode(code: string, origin: string): Promise<{ email: string }> {
  const d = await tokenCall({ grant_type: "authorization_code", code, redirect_uri: redirectUri(origin) });
  if (!d.refresh_token) throw new Error("Google did not return a refresh token. Remove the app at myaccount.google.com/permissions and connect again.");
  const email = emailFromIdToken(d.id_token ?? "");
  if (!email) throw new Error("Could not read the connected email address.");
  await saveTokens({ refresh_token: d.refresh_token, access_token: d.access_token, expires_at: Date.now() + (d.expires_in ?? 3600) * 1000, email, connected_at: Date.now() });
  return { email };
}

export async function accessToken(): Promise<string> {
  const t = await loadTokens();
  if (!t || !t.data.refresh_token) throw new Error("Google is not connected.");
  if (t.data.access_token && (t.data.expires_at ?? 0) > Date.now() + 60_000) return t.data.access_token;
  const d = await tokenCall({ grant_type: "refresh_token", refresh_token: t.data.refresh_token });
  await saveTokens({ ...t.data, access_token: d.access_token, expires_at: Date.now() + (d.expires_in ?? 3600) * 1000 });
  return d.access_token;
}

// ---------------------------------------------------------------- sending

const headerSafe = (s: string) => s.replace(/[\r\n\u0000-\u001f]+/g, " ").trim();
const rfc2047 = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);

/** RFC 2822 message, base64url encoded for the Gmail API. Headers can never be injected through values. */
export function buildRaw(m: { from: string; to: string; subject: string; text: string; inReplyTo?: string }): string {
  const lines = [
    `From: ${headerSafe(m.from)}`,
    `To: ${headerSafe(m.to)}`,
    `Subject: ${rfc2047(headerSafe(m.subject))}`,
    ...(m.inReplyTo ? [`In-Reply-To: ${headerSafe(m.inReplyTo)}`, `References: ${headerSafe(m.inReplyTo)}`] : []),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(m.text, "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n"),
  ];
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}

export async function sendGmail(e: { to: string; subject: string; body: string }): Promise<void> {
  const t = await loadTokens();
  if (!t || !t.data.email) throw new Error("Google is not connected.");
  const token = await accessToken();
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ raw: buildRaw({ from: t.data.email, to: e.to, subject: e.subject, text: e.body }) }),
  });
  if (!res.ok) throw new Error(`Gmail ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

export const gmailTransport = { send: sendGmail };

// ---------------------------------------------------------------- receiving

export interface InboundMail { from: string; subject: string; text: string; message_id: string }

function plainText(payload: any): string {
  if (!payload) return "";
  const walk = (p: any): string => {
    if (p.mimeType === "text/plain" && p.body?.data) return Buffer.from(p.body.data, "base64url").toString("utf8");
    for (const part of p.parts ?? []) { const t = walk(part); if (t) return t; }
    return "";
  };
  return walk(payload);
}

/** Recent inbox mail whose subject carries an [EVENT-ID]. Never includes our own sent mail. */
export async function pollInbox(maxResults = 40): Promise<InboundMail[]> {
  const t = await loadTokens();
  if (!t || !t.data.email) throw new Error("Google is not connected.");
  const token = await accessToken();
  const h = { authorization: `Bearer ${token}` };
  const q = encodeURIComponent(`in:inbox newer_than:3d subject:"[" -from:${t.data.email}`);
  const list = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${q}&maxResults=${maxResults}`, { headers: h });
  if (!list.ok) throw new Error(`Gmail ${list.status}: ${(await list.text()).slice(0, 200)}`);
  const ids: { id: string }[] = (await list.json()).messages ?? [];
  const out: InboundMail[] = [];
  for (const { id } of ids) {
    const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, { headers: h });
    if (!r.ok) continue;
    const m: any = await r.json();
    const hdr = (n: string) => (m.payload?.headers ?? []).find((x: any) => x.name.toLowerCase() === n)?.value ?? "";
    out.push({ from: hdr("from"), subject: hdr("subject"), text: plainText(m.payload) || m.snippet || "", message_id: hdr("message-id") || `gmail:${id}` });
  }
  return out;
}

// ---------------------------------------------------------------- bounces

export interface Bounce { recipient: string; reason: string; at: number; message_id: string }

function allBodies(payload: any): string {
  const out: string[] = [];
  const walk = (p: any) => {
    if (!p) return;
    if (p.body?.data && /^(text\/|message\/delivery-status)/.test(p.mimeType ?? "")) out.push(Buffer.from(p.body.data, "base64url").toString("utf8"));
    for (const x of p.parts ?? []) walk(x);
  };
  walk(payload);
  return out.join("\n");
}
const decodeEntities = (s: string) => s.replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");

/** Delivery-failure notices ("Mail Delivery Subsystem") from the last 3 days, with the address that failed. */
export async function pollBounces(maxResults = 30): Promise<Bounce[]> {
  const t = await loadTokens();
  if (!t || !t.data.email) throw new Error("Google is not connected.");
  const token = await accessToken();
  const h = { authorization: `Bearer ${token}` };
  const q = encodeURIComponent("(from:mailer-daemon OR from:postmaster) newer_than:3d");
  const list = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${q}&maxResults=${maxResults}`, { headers: h });
  if (!list.ok) throw new Error(`Gmail ${list.status}: ${(await list.text()).slice(0, 200)}`);
  const ids: { id: string }[] = (await list.json()).messages ?? [];
  const out: Bounce[] = [];
  for (const { id } of ids) {
    const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, { headers: h });
    if (!r.ok) continue;
    const m: any = await r.json();
    const text = decodeEntities(allBodies(m.payload) + "\n" + (m.snippet ?? ""));
    const rec =
      /Final-Recipient:\s*rfc822;\s*<?([^\s<>;]+@[^\s<>;]+)>?/i.exec(text)?.[1] ??
      /delivered to\s+<?([^\s<>]+@[^\s<>]+?)>?\s+because/i.exec(text)?.[1] ??
      /(?:to|for)\s+<([^<>\s]+@[^<>\s]+)>/i.exec(text)?.[1];
    if (!rec) continue;
    const reason = decodeEntities(m.snippet ?? "Delivery failed").replace(/\s+/g, " ").slice(0, 180);
    out.push({ recipient: rec.toLowerCase(), reason, at: Number(m.internalDate) || Date.now(), message_id: m.id });
  }
  return out;
}
