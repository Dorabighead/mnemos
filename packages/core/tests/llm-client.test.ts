import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { MnemosConfig } from "@mnemos/shared";
import { loadConfig } from "../src/config/index.js";
import { CliAgentClient, createLLMClient } from "../src/evolution/cli-agent-client.js";
import {
  LLMHttpError,
  OpenAICompatibleClient,
  extractJsonObject,
  isLocalBaseUrl,
  resolveLLMApiKey,
} from "../src/evolution/llm-client.js";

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
          JSON.stringify({
            choices: [{ message: { content: '{"ok":true}' } }],
            usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
          }),
          { status: 200 },
        );
      }),
    );

    const client = new OpenAICompatibleClient(baseCfg, "test-key", { retryBaseMs: 10 });
    const res = await client.completeJson([{ role: "user", content: "hi" }], TestSchema);
    expect(res.ok).toBe(true);
    expect(calls).toBe(2);
    expect(client.getUsageStats()).toEqual({
      calls: 1,
      promptTokens: 120,
      completionTokens: 30,
      totalTokens: 150,
    });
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

  it("loads sibling .env without overwriting system env, applies base_url/model env overrides, supports config api_key, and allows keyless local Ollama", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mnemos-cfg-env-"));
    const cfgPath = path.join(dir, "config.yaml");
    fs.writeFileSync(
      cfgPath,
      [
        "vault:",
        `  root: "${path.join(dir, "vault").replace(/\\/g, "/")}"`,
        `drafts_dir: "${path.join(dir, "drafts").replace(/\\/g, "/")}"`,
        `state_dir: "${path.join(dir, "state").replace(/\\/g, "/")}"`,
        "evolution_service:",
        '  base_url: "https://api.deepseek.com/v1"',
        '  model: "deepseek-chat"',
        '  api_key: "sk-from-yaml"',
        '  api_key_env: "MNEMOS_TEST_KEY_ENV"',
      ].join("\n"),
      "utf-8",
    );
    fs.writeFileSync(
      path.join(dir, ".env"),
      [
        "# comment line",
        'MNEMOS_TEST_KEY_ENV="sk-from-dotenv"',
        "MNEMOS_LLM_BASE_URL=https://gateway.corp.local/v1",
        "MNEMOS_LLM_MODEL=deepseek-reasoner",
        "MNEMOS_EXISTING_SYS=from-dotenv",
      ].join("\n"),
      "utf-8",
    );

    const prevKey = process.env.MNEMOS_TEST_KEY_ENV;
    const prevBase = process.env.MNEMOS_LLM_BASE_URL;
    const prevModel = process.env.MNEMOS_LLM_MODEL;
    const prevSys = process.env.MNEMOS_EXISTING_SYS;

    try {
      delete process.env.MNEMOS_TEST_KEY_ENV;
      delete process.env.MNEMOS_LLM_BASE_URL;
      delete process.env.MNEMOS_LLM_MODEL;
      process.env.MNEMOS_EXISTING_SYS = "from-system";

      const loaded = loadConfig(cfgPath);
      expect(process.env.MNEMOS_EXISTING_SYS).toBe("from-system");
      expect(loaded.evolution_service.base_url).toBe("https://gateway.corp.local/v1");
      expect(loaded.evolution_service.model).toBe("deepseek-reasoner");
      // Env (.env) takes precedence over config.yaml api_key
      expect(resolveLLMApiKey(loaded.evolution_service)).toBe("sk-from-dotenv");

      // Without env var, falls back to config.yaml api_key
      delete process.env.MNEMOS_TEST_KEY_ENV;
      expect(resolveLLMApiKey(loaded.evolution_service)).toBe("sk-from-yaml");
      expect(createLLMClient(loaded)).toBeDefined();

      // Local Ollama loopback needs no API key
      const localCfg: MnemosConfig = {
        ...loaded,
        evolution_service: {
          ...loaded.evolution_service,
          base_url: "http://127.0.0.1:11434/v1",
          api_key: undefined,
        },
      };
      expect(isLocalBaseUrl(localCfg.evolution_service.base_url)).toBe(true);
      expect(resolveLLMApiKey(localCfg.evolution_service)).toBe("ollama");
      const localClient = createLLMClient(localCfg);
      expect(localClient).toBeDefined();

      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          new Response(
            JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }),
            { status: 200 },
          ),
        ),
      );
      const localRes = await localClient!.completeJson([{ role: "user", content: "ping" }], TestSchema);
      expect(localRes.ok).toBe(true);

      // Remote endpoint without any key still returns undefined / throws 401
      const remoteNoKeyCfg: MnemosConfig = {
        ...loaded,
        evolution_service: {
          ...loaded.evolution_service,
          base_url: "https://api.deepseek.com/v1",
          api_key: undefined,
        },
      };
      expect(createLLMClient(remoteNoKeyCfg)).toBeUndefined();
      const rawClient = new OpenAICompatibleClient(remoteNoKeyCfg.evolution_service);
      await expect(rawClient.completeJson([{ role: "user", content: "hi" }], TestSchema)).rejects.toThrow(
        LLMHttpError,
      );
    } finally {
      if (prevKey === undefined) delete process.env.MNEMOS_TEST_KEY_ENV;
      else process.env.MNEMOS_TEST_KEY_ENV = prevKey;
      if (prevBase === undefined) delete process.env.MNEMOS_LLM_BASE_URL;
      else process.env.MNEMOS_LLM_BASE_URL = prevBase;
      if (prevModel === undefined) delete process.env.MNEMOS_LLM_MODEL;
      else process.env.MNEMOS_LLM_MODEL = prevModel;
      if (prevSys === undefined) delete process.env.MNEMOS_EXISTING_SYS;
      else process.env.MNEMOS_EXISTING_SYS = prevSys;
    }
  });

  it("CliAgentClient detects .cmd on win32 and passes multi-line prompts via stdin instead of argv", async () => {
    const probed: string[] = [];
    const spec = CliAgentClient.detectBinary("win32", (file) => {
      probed.push(file);
      if (file === "codex.cmd") return "codex 1.0.0";
      throw new Error("ENOENT");
    });
    expect(probed[0]).toBe("claude.cmd");
    expect(spec).toEqual({ kind: "codex", command: "codex.cmd", useShell: true });

    let seenArgs: readonly string[] = [];
    let seenInput: string | undefined;
    let seenShell: boolean | undefined;
    const client = new CliAgentClient(spec, (_file, args, opts) => {
      seenArgs = args;
      seenInput = opts.input;
      seenShell = opts.shell;
      return 'Prose prefix\n{"ok": true}\n';
    });

    const res = await client.completeJson(
      [
        { role: "system", content: 'Line 1 with "quotes"' },
        { role: "user", content: "Line 2\nLine 3" },
      ],
      TestSchema,
    );
    expect(res.ok).toBe(true);
    expect(seenArgs).toEqual(["exec", "-"]);
    expect(seenInput).toContain('Line 1 with "quotes"');
    expect(seenInput).toContain("Line 2\nLine 3");
    expect(seenShell).toBe(true);
  });
});
