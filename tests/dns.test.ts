import { promises as dns } from "dns";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unreachableDomains } from "@/lib/dns";

beforeEach(() => { process.env.DNS_CHECK = "1"; });
afterEach(() => { vi.restoreAllMocks(); process.env.DNS_CHECK = "0"; });

describe("domain check (catches typos like mail.acme-corp.co.in before anything is sent)", () => {
  it("flags a domain that does not exist", async () => {
    vi.spyOn(dns, "resolveMx").mockImplementation(async (d: string) => { if (d === "good.org") return [{ exchange: "mx.good.org", priority: 10 }]; throw Object.assign(new Error("x"), { code: "ENOTFOUND" }); });
    vi.spyOn(dns, "resolve4").mockRejectedValue(Object.assign(new Error("x"), { code: "ENOTFOUND" }));
    expect(await unreachableDomains(["a@good.org", "b@mail.acme-corp.co.in", "c@mail.acme-corp.co.in"])).toEqual(["mail.acme-corp.co.in"]);
  });
  it("accepts a domain with no MX record but an address record", async () => {
    vi.spyOn(dns, "resolveMx").mockRejectedValue(Object.assign(new Error("x"), { code: "ENODATA" }));
    vi.spyOn(dns, "resolve4").mockResolvedValue(["1.2.3.4"]);
    expect(await unreachableDomains(["a@site.org"])).toEqual([]);
  });
  it("never blocks on network trouble: timeouts and refusals are not treated as 'does not exist'", async () => {
    vi.spyOn(dns, "resolveMx").mockRejectedValue(Object.assign(new Error("x"), { code: "ECONNREFUSED" }));
    expect(await unreachableDomains(["a@anything.org"])).toEqual([]);
  });
  it("can be switched off", async () => {
    process.env.DNS_CHECK = "0";
    const spy = vi.spyOn(dns, "resolveMx");
    expect(await unreachableDomains(["a@x.org"])).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });
});
