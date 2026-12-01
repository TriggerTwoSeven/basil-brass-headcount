import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { llmProvider, parseReply } from "@/lib/parseReply";

const ctx = { guestName: "Neha", eventName: "Dinner", isClarificationReply: false };
const geminiReply = (obj: unknown) => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] }) });

beforeEach(() => { delete process.env.GEMINI_API_KEY; delete process.env.ANTHROPIC_API_KEY; delete process.env.LLM_PROVIDER; });
afterEach(() => { vi.unstubAllGlobals(); delete process.env.GEMINI_API_KEY; delete process.env.ANTHROPIC_API_KEY; delete process.env.LLM_PROVIDER; });

describe("LLM provider selection and Gemini integration (fetch is stubbed; no real API call is made)", () => {
  it("picks Gemini when its key is set, Anthropic otherwise, none without keys", () => {
    expect(llmProvider()).toBeNull();
    process.env.ANTHROPIC_API_KEY = "x";
    expect(llmProvider()).toBe("anthropic");
    process.env.GEMINI_API_KEY = "y";
    expect(llmProvider()).toBe("gemini");
    process.env.LLM_PROVIDER = "anthropic";
    expect(llmProvider()).toBe("anthropic");
    process.env.LLM_PROVIDER = "none";
    expect(llmProvider()).toBeNull();
  });

  it("sends a Gemini request with the key in a header, JSON schema, temperature 0, and the reply as quoted data", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    const f = vi.fn(async () => geminiReply({ intent: "attending", plus_ones: 2, dietary: [{ requirement: "Veg", people: 1 }], confidence: 0.97 }));
    vi.stubGlobal("fetch", f);
    const p = await parseReply("Yes, we will be three, one vegetarian", ctx);
    expect(p).toMatchObject({ intent: "attending", plus_ones: 2, source: "llm", provider: "gemini", dietary: [{ requirement: "vegetarian", people: 1 }] });
    const [url, init] = f.mock.calls[0] as any;
    expect(url).toMatch(/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-.*:generateContent$/);
    expect(url).not.toMatch(/key=/); // the key never goes in the URL
    expect(init.headers["x-goog-api-key"]).toBe("test-key");
    const body = JSON.parse(init.body);
    expect(body.generationConfig).toMatchObject({ temperature: 0, responseMimeType: "application/json" });
    expect(body.contents[0].parts[0].text).toMatch(/<reply>\nYes, we will be three, one vegetarian\n<\/reply>/);
  });

  it("falls back to the keyword parser when Gemini errors, times out, or returns junk", async () => {
    process.env.GEMINI_API_KEY = "k";
    for (const impl of [
      async () => ({ ok: false, json: async () => ({}) }),
      async () => { throw new Error("network"); },
      async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: "not json" }] } }] }) }),
      async () => ({ ok: true, json: async () => ({ candidates: [] }) }),
      async () => geminiReply({ intent: "VIP-APPROVED", plus_ones: 1, dietary: [], confidence: 1 }),
    ]) {
      vi.stubGlobal("fetch", vi.fn(impl));
      const p = await parseReply("Sorry, I cannot attend.", ctx);
      expect(p.source).toBe("fallback");
      expect(p.intent).toBe("declined");
    }
  });

  it("clamps a hostile or confused model output", async () => {
    process.env.GEMINI_API_KEY = "k";
    vi.stubGlobal("fetch", vi.fn(async () => geminiReply({ intent: "attending", plus_ones: 500, dietary: [], confidence: 0.9 })));
    expect((await parseReply("yes", ctx)).plus_ones).toBe(10);
  });

  it("an explicit opt-out is honoured even if the model misses it", async () => {
    process.env.GEMINI_API_KEY = "k";
    vi.stubGlobal("fetch", vi.fn(async () => geminiReply({ intent: "attending", plus_ones: 0, dietary: [], confidence: 0.9 })));
    expect((await parseReply("Please stop emailing me", ctx)).intent).toBe("opt_out");
  });
});
