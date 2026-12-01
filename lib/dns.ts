import { promises as dns } from "dns";

const withTimeout = <T,>(p: Promise<T>, ms = 3000): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(Object.assign(new Error("timeout"), { code: "ETIMEOUT" })), ms))]);

/**
 * Domains that definitely do not exist (so mail to them will bounce). Only a clear "not found"
 * counts; timeouts or being offline are ignored, so this never blocks a legitimate event.
 */
export async function unreachableDomains(emails: string[]): Promise<string[]> {
  if (process.env.DNS_CHECK === "0") return [];
  const domains = [...new Set(emails.map((e) => e.split("@")[1]?.toLowerCase()).filter(Boolean) as string[])];
  const bad: string[] = [];
  await Promise.all(domains.map(async (d) => {
    const missing = (e: any) => e?.code === "ENOTFOUND" || e?.code === "ENODATA";
    try { if ((await withTimeout(dns.resolveMx(d))).length) return; } catch (e) { if (!missing(e)) return; }
    try { await withTimeout(dns.resolve4(d)); return; } catch (e) { if (missing(e)) bad.push(d); }
  }));
  return bad;
}
