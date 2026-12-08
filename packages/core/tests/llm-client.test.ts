import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { MnemosConfig } from "@mnemos/shared";
import { LLMHttpError, OpenAICompatibleClient, extractJsonObject } from "../src/evolution/llm-client.js";

const baseCfg: MnemosConfig["evolution_service"] = {
  executor: "api",
  base_url: "https://api.example.com/v1",
  model: "deepseek-chat",
  api_key_env: "MNEMOS_LLM_API_KEY",
  evaluator: "builtin",
  auto_promote_after: 3,
};

const TestSchema = z.object({ ok: z.boolean() });

describe("OpenAICompatibleClient robustness (T17)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("extracts JSON even when wrapped in prose or markdown fences", () => {
    const raw = 'Here is the result:\n```json\n{"ok": true}\n```\nHope that helps!';
    expect(extractJsonObject(raw)).toEqual({ ok: true });
  });

  it("retries 429 with backoff and succeeds on subsequent attempt", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          return new Response("rate limited", { status: 429 });
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }),
          { status: 200 },
        );
      }),
    );

    const client = new OpenAICompatibleClient(baseCfg, "test-key", { retryBaseMs: 10 });
    const res = await client.completeJson([{ role: "user", content: "hi" }], TestSchema);
    expect(res.ok).toBe(true);
    expect(calls).toBe(2);
  });

  it("throws LLMHttpError(401) immediately without retrying", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        return new Response("unauthorized", { status: 401 });
      }),
    );

    const client = new OpenAICompatibleClient(baseCfg, "bad-key", { retryBaseMs: 10 });
    await expect(client.completeJson([{ role: "user", content: "hi" }], TestSchema)).rejects.toThrow(
      LLMHttpError,
    );
    expect(calls).toBe(1);
  });

  it("downgrades and retries once when backend rejects response_format with 400", async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        seenBodies.push(parsed);
        if (seenBodies.length === 1) {
          return new Response("Unsupported parameter: response_format", { status: 400 });
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }),
          { status: 200 },
        );
      }),
    );

    const client = new OpenAICompatibleClient(baseCfg, "test-key", { retryBaseMs: 10 });
    const res = await client.completeJson([{ role: "user", content: "hi" }], TestSchema);
    expect(res.ok).toBe(true);
    expect(seenBodies.length).toBe(2);
    expect(seenBodies[0]?.response_format).toBeDefined();
    expect(seenBodies[1]?.response_format).toBeUndefined();
  });

  it("aborts when request exceeds configured timeoutMs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "TimeoutError"));
          });
        });
      }),
    );

    const client = new OpenAICompatibleClient(baseCfg, "test-key", { timeoutMs: 30, retryBaseMs: 5 });
    await expect(client.completeJson([{ role: "user", content: "hi" }], TestSchema)).rejects.toThrow();
  });
});
