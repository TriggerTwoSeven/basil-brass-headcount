import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authUrl, buildRaw, connectWithCode, disconnectGoogle, googleStatus, pollInbox, sendGmail } from "@/lib/google";
import { getMailSettings, saveMailSettings } from "@/lib/mail";
import { pollGmailIfDue, tickAll } from "@/lib/service";
import { EV, freshStore, guest, outbox, say, start, state } from "./helpers";

const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const idToken = (email: string) => `${b64u({ alg: "none" })}.${b64u({ email })}.sig`;
const decodeRaw = (raw: string) => Buffer.from(raw, "base64url").toString("utf8");

interface Net { calls: { url: string; init?: any }[]; sent: string[]; inbox: any[]; bounces?: any[]; tokenFails?: boolean }
function stubGoogle(net: Net, me = "host@mygmail.org") {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: any) => {
    net.calls.push({ url, init });
    const json = (o: unknown, ok = true, status = 200) => ({ ok, status, json: async () => o, text: async () => JSON.stringify(o) });
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      if (net.tokenFails) return json({ error: "invalid_grant", error_description: "Bad code" }, false, 400);
      const p = new URLSearchParams(init.body);
      return json(p.get("grant_type") === "authorization_code"
        ? { access_token: "AT1", refresh_token: "RT1", expires_in: 3600, id_token: idToken(me) }
        : { access_token: "AT2", expires_in: 3600 });
    }
    if (url.includes("/messages/send")) { net.sent.push(decodeRaw(JSON.parse(init.body).raw)); return json({ id: "sent1" }); }
    if (url.includes("/messages?q=")) {
      const q = decodeURIComponent(url);
      return json({ messages: (q.includes("mailer-daemon") ? net.bounces ?? [] : net.inbox).map((m) => ({ id: m.id })) });
    }
    const one = url.match(/\/messages\/([^?]+)\?format=full/);
    if (one) {
      const b = (net.bounces ?? []).find((x) => x.id === one[1]);
      if (b) return json({ id: b.id, internalDate: String(b.at), snippet: b.snippet, payload: { mimeType: "text/plain", headers: [], body: { data: Buffer.from(b.body).toString("base64url") } } });
      const m = net.inbox.find((x) => x.id === one[1])!;
      return json({ id: m.id, snippet: m.text, payload: { mimeType: "text/plain", headers: [{ name: "From", value: m.from }, { name: "Subject", value: m.subject }, { name: "Message-ID", value: m.mid }], body: { data: Buffer.from(m.text).toString("base64url") } } });
    }
    if (url.includes("oauth2.googleapis.com/revoke")) return json({});
    return json({}, false, 404);
  }));
}
const newNet = (): Net => ({ calls: [], sent: [], inbox: [] });

beforeEach(() => { freshStore(); process.env.GOOGLE_CLIENT_ID = "123-abc.apps.googleusercontent.com"; process.env.GOOGLE_CLIENT_SECRET = "GOCSPX-test-secret"; });
afterEach(() => { vi.unstubAllGlobals(); delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET; });

describe("Google OAuth", () => {
  it("builds a consent URL with offline access, the minimum scopes, the exact redirect URI and a state", () => {
    const u = new URL(authUrl("http://localhost:3100", "STATE123"));
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("redirect_uri")).toBe("http://localhost:3100/api/google/callback");
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("state")).toBe("STATE123");
    const scopes = u.searchParams.get("scope")!;
    expect(scopes).toMatch(/gmail\.send/);
    expect(scopes).toMatch(/gmail\.readonly/);
    expect(scopes).not.toMatch(/mail\.google\.com\/|gmail\.modify|gmail\.compose/); // nothing broader than needed
  });

  it("exchanges the code, remembers who connected, and never exposes tokens through status", async () => {
    const net = newNet(); stubGoogle(net);
    expect(await googleStatus()).toMatchObject({ configured: true, connected: false });
    const r = await connectWithCode("CODE", "http://localhost:3100");
    expect(r.email).toBe("host@mygmail.org");
    const tokenCall = net.calls.find((c) => c.url.includes("/token"))!;
    const p = new URLSearchParams(tokenCall.init.body);
    expect(p.get("code")).toBe("CODE");
    expect(p.get("redirect_uri")).toBe("http://localhost:3100/api/google/callback");
    const st = await googleStatus();
    expect(st).toMatchObject({ connected: true, email: "host@mygmail.org" });
    expect(JSON.stringify(st)).not.toMatch(/RT1|AT1/);
  });

  it("surfaces Google's error when the code is rejected and stays disconnected", async () => {
    const net = newNet(); net.tokenFails = true; stubGoogle(net);
    await expect(connectWithCode("BAD", "http://localhost:3100")).rejects.toThrow(/Bad code/);
    expect((await googleStatus()).connected).toBe(false);
  });

  it("disconnect forgets the account", async () => {
    const net = newNet(); stubGoogle(net);
    await connectWithCode("C", "http://localhost:3100");
    await disconnectGoogle();
    expect((await googleStatus()).connected).toBe(false);
  });
});

describe("Gmail sending", () => {
  it("sends through the Gmail API as the connected user, with a bearer token and a well-formed message", async () => {
    const net = newNet(); stubGoogle(net);
    await connectWithCode("C", "http://localhost:3100");
    await sendGmail({ to: "friend@guests.org", subject: "[EV-01] Invitation to Dinner", body: "Hello there" });
    const call = net.calls.find((c) => c.url.includes("/messages/send"))!;
    expect(call.init.headers.authorization).toBe("Bearer AT1");
    const mime = net.sent[0];
    expect(mime).toMatch(/^From: host@mygmail\.org\r\n/);
    expect(mime).toMatch(/\r\nTo: friend@guests\.org\r\n/);
    expect(mime).toMatch(/\r\nSubject: \[EV-01\] Invitation to Dinner\r\n/);
    const body = mime.split("\r\n\r\n")[1].replace(/\r\n/g, "");
    expect(Buffer.from(body, "base64").toString("utf8")).toBe("Hello there");
  });

  it("refreshes an expired access token once and then reuses it", async () => {
    const net = newNet(); stubGoogle(net);
    await connectWithCode("C", "http://localhost:3100");
    const { getStore } = await import("@/lib/store");
    const cur = (await getStore().get<any>("global:google"))!;
    await getStore().put("global:google", { ...cur.data, expires_at: Date.now() - 1000 }, cur.version);
    await sendGmail({ to: "a@guests.org", subject: "s", body: "b" });
    await sendGmail({ to: "a@guests.org", subject: "s", body: "b" });
    expect(net.calls.filter((c) => c.url.includes("/token") && new URLSearchParams(c.init.body).get("grant_type") === "refresh_token")).toHaveLength(1);
    expect(net.calls.filter((c) => c.url.includes("/messages/send"))[1].init.headers.authorization).toBe("Bearer AT2");
  });

  it("cannot be header-injected through subject or recipient, and encodes non-ASCII subjects", () => {
    const raw = decodeRaw(buildRaw({ from: "me@x.org", to: "a@b.org\r\nBcc: evil@x.org", subject: "Hi\r\nBcc: evil@x.org", text: "body" }));
    const headers = raw.split("\r\n\r\n")[0].split("\r\n");
    expect(headers.some((h) => /^Bcc:/i.test(h))).toBe(false);
    const uni = decodeRaw(buildRaw({ from: "me@x.org", to: "a@b.org", subject: "Café ₹40,000 dinner", text: "x" }));
    expect(uni).toMatch(/Subject: =\?UTF-8\?B\?/);
  });

  it("throws a clear error when not connected", async () => {
    await expect(sendGmail({ to: "a@b.org", subject: "s", body: "b" })).rejects.toThrow(/not connected/i);
  });
});

describe("live delivery through Gmail is limited by the allowlist", () => {
  it("sends only to the connected address and allowlisted addresses; everyone else is recorded, never emailed", async () => {
    const net = newNet(); stubGoogle(net, "host@mygmail.org");
    await connectWithCode("C", "http://localhost:3100");
    await saveMailSettings("live", ["friend@guests.org", "@trusted.org"]);
    await start({ ...EV, host_email: "host@mygmail.org" }, [
      guest(1, { email: "friend@guests.org" }), guest(2, { email: "x@trusted.org" }), guest(3, { email: "stranger@other.com" }), guest(4, { email: "t@example.com" }),
    ]);
    const to = net.sent.map((m) => /To: (.*)\r\n/.exec(m)![1]).sort();
    expect(to).toEqual(["friend@guests.org", "x@trusted.org"]);
    const ob = await outbox();
    expect(ob.find((o) => o.to === "stranger@other.com")!.status).toBe("logged");
    expect(ob.find((o) => o.to === "t@example.com")!.status).toBe("logged");
    expect(ob.find((o) => o.to === "stranger@other.com")!.error).toMatch(/allowlist/);
  });

  it("the host report goes out from the connected account even with an empty allowlist (own address is always allowed)", async () => {
    const net = newNet(); stubGoogle(net, "host@mygmail.org");
    await connectWithCode("C", "http://localhost:3100");
    await saveMailSettings("live", []);
    await start({ ...EV, host_email: "host@mygmail.org" }, [guest(1, { email: "g@other.com" })]);
    expect(net.sent).toHaveLength(0); // the guest is not allowed
    const { timeTravel } = await import("@/lib/service");
    await timeTravel("EV-01", 46);
    expect(net.sent.some((m) => /Subject: \[EV-01\] Final headcount/.test(m) && /To: host@mygmail\.org/.test(m))).toBe(true);
  });

  it("default is recorded-only: nothing is sent until live is switched on, even when Google is connected", async () => {
    const net = newNet(); stubGoogle(net);
    await connectWithCode("C", "http://localhost:3100");
    expect((await getMailSettings()).mode).toBe("log");
    await start({ ...EV, host_email: "host@mygmail.org" }, [guest(1, { email: "host@mygmail.org" })]);
    expect(net.sent).toHaveLength(0);
  });
});

describe("reading replies from the inbox", () => {
  const inboxMsg = (over: Record<string, string> = {}) => ({ id: "m1", from: "Guest One <guest1@example.com>", subject: "Re: [EV-01] Invitation to Annual Client Dinner", text: "Yes, will bring my wife", mid: "<mid-1@mail>", ...over });

  it("turns inbox replies into guest replies, once, even when polled repeatedly", async () => {
    const net = newNet(); net.inbox = [inboxMsg()]; stubGoogle(net);
    await connectWithCode("C", "http://localhost:3100");
    await saveMailSettings("live", []);
    await start({ ...EV, host_email: "host@mygmail.org" }, [guest(1), guest(2)]);
    const a = await pollGmailIfDue(true);
    const b = await pollGmailIfDue(true);
    expect(a).toMatchObject({ polled: true, messages: 1, accepted: 1 });
    expect(b.accepted).toBe(0);
    const s = await state();
    expect(s.replies["G001"]).toHaveLength(1);
    expect(s.guests[0].plusOnes).toBe(1);
  });

  it("ignores mail that is not about an event or not from a guest", async () => {
    const net = newNet();
    net.inbox = [inboxMsg({ id: "a", mid: "<a>", from: "Stranger <s@x.com>" }), inboxMsg({ id: "b", mid: "<b>", subject: "[EV-99] hi" }), inboxMsg({ id: "c", mid: "<c>", subject: "Lunch?" })];
    stubGoogle(net); await connectWithCode("C", "http://localhost:3100");
    await start({ ...EV, host_email: "host@mygmail.org" }, [guest(1)]);
    const r = await pollGmailIfDue(true);
    expect(r.accepted).toBe(0);
    expect(Object.keys((await state()).replies)).toHaveLength(0);
  });

  it("does not poll unless live mode is on, and reports errors instead of throwing", async () => {
    const net = newNet(); stubGoogle(net); await connectWithCode("C", "http://localhost:3100");
    expect(await pollGmailIfDue()).toMatchObject({ polled: false });
    await saveMailSettings("live", []);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}), text: async () => "unauthorized" })));
    const { getStore } = await import("@/lib/store");
    const cur = (await getStore().get<any>("global:google"))!;
    await getStore().put("global:google", { ...cur.data, expires_at: Date.now() + 3_600_000 }, cur.version);
    const r = await pollGmailIfDue(true);
    expect(r.polled).toBe(true);
    expect(r.error).toMatch(/401/);
  });

  it("polling asks Gmail only for recent inbox mail with a bracketed subject, excluding our own sent mail", async () => {
    const net = newNet(); stubGoogle(net, "host@mygmail.org"); await connectWithCode("C", "http://localhost:3100");
    await pollInbox();
    const q = decodeURIComponent(net.calls.find((c) => c.url.includes("/messages?q="))!.url);
    expect(q).toMatch(/in:inbox/);
    expect(q).toMatch(/newer_than:3d/);
    expect(q).toMatch(/-from:host@mygmail\.org/);
  });

  it("the dashboard tick advances events and polls without throwing when nothing is connected", async () => {
    await start(EV, [guest(1)]);
    await expect(tickAll()).resolves.toBeTruthy();
    void say;
  });
});

describe("delivery failures (bounces)", () => {
  const bounce = (to: string, at: number) => ({
    id: "b-" + to, at, snippet: `Address not found Your message wasn&#39;t delivered to ${to} because the domain bad.example.org couldn&#39;t be found.`,
    body: `Address not found\nYour message wasn't delivered to ${to} because the domain bad.example.org couldn't be found.`,
  });
  const liveSetup = async (net: Net, allow: string[]) => {
    stubGoogle(net, "host@mygmail.org");
    await connectWithCode("C", "http://localhost:3100");
    await saveMailSettings("live", allow);
  };

  it("marks an email Gmail accepted as bounced when the recipient's server rejects it, and shows it as needing attention", async () => {
    const net = newNet(); await liveSetup(net, ["friend@guests.org"]);
    await start({ ...EV, host_email: "host@mygmail.org" }, [guest(1, { email: "friend@guests.org" })]);
    expect((await outbox())[0].status).toBe("sent");
    net.bounces = [bounce("friend@guests.org", Date.now() + 1000)];
    await pollGmailIfDue(true);
    const o = (await outbox())[0];
    expect(o.status).toBe("bounced");
    expect(o.error).toMatch(/couldn't be found/);
    const { activityAcrossEvents } = await import("@/lib/service");
    const a = await activityAcrossEvents();
    expect(a.attention.some((x) => /bounced/.test(x.text) && /friend@guests\.org/.test(x.text))).toBe(true);
  });

  it("a bounce does not mark an email that was sent after it (e.g. a corrected resend)", async () => {
    const net = newNet(); await liveSetup(net, ["friend@guests.org"]);
    await start({ ...EV, host_email: "host@mygmail.org" }, [guest(1, { email: "friend@guests.org" })]);
    net.bounces = [bounce("friend@guests.org", Date.now() - 60_000)]; // older than the send
    await pollGmailIfDue(true);
    expect((await outbox())[0].status).toBe("sent");
  });

  it("ignores bounces for addresses we never emailed", async () => {
    const net = newNet(); await liveSetup(net, ["friend@guests.org"]);
    await start({ ...EV, host_email: "host@mygmail.org" }, [guest(1, { email: "friend@guests.org" })]);
    net.bounces = [bounce("someone.else@elsewhere.org", Date.now() + 1000)];
    await pollGmailIfDue(true);
    expect((await outbox())[0].status).toBe("sent");
  });
});

describe("emails held back by the allowlist can be sent once the address is allowed", () => {
  it("recorded now, sent after allowing the address, and never sent twice", async () => {
    const net = newNet(); stubGoogle(net, "host@mygmail.org");
    await connectWithCode("C", "http://localhost:3100");
    await saveMailSettings("live", []); // friend not allowed yet
    await start({ ...EV, host_email: "host@mygmail.org" }, [guest(1, { email: "friend@guests.org" })]);
    expect((await outbox())[0]).toMatchObject({ status: "logged" });
    expect(net.sent).toHaveLength(0);
    const { resendRecorded } = await import("@/lib/service");
    expect(await resendRecorded("EV-01")).toMatchObject({ requeued: 1, sent: 0, still_blocked: 1 }); // still not allowed
    await saveMailSettings("live", ["friend@guests.org"]);
    expect(await resendRecorded("EV-01")).toMatchObject({ requeued: 1, sent: 1, still_blocked: 0 });
    expect(net.sent).toHaveLength(1);
    expect(await resendRecorded("EV-01")).toMatchObject({ requeued: 0, sent: 0 });
    expect(net.sent).toHaveLength(1);
  });
  it("does not resend emails that were recorded because sending was off (only the allowlist-held ones)", async () => {
    const net = newNet(); stubGoogle(net, "host@mygmail.org");
    await connectWithCode("C", "http://localhost:3100");
    await start({ ...EV, host_email: "host@mygmail.org" }, [guest(1, { email: "friend@guests.org" })]); // mode is log
    const { resendRecorded } = await import("@/lib/service");
    expect((await resendRecorded("EV-01")).requeued).toBe(0);
  });
});
