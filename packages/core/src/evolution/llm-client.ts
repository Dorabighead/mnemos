import type { z } from "zod";
import type { MnemosConfig } from "@mnemos/shared";
import type { LLMMessage, LLMPort, LLMUsageStats } from "../ports/index.js";

export class LLMHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "LLMHttpError";
  }
}

export function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error(`Failed to extract JSON object from LLM response: ${trimmed.slice(0, 120)}`);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    return LOOPBACK_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Resolve LLM API key with strict precedence:
 * explicit override > process.env[api_key_env] > config.yaml api_key > "ollama" placeholder for local loopback.
 */
export function resolveLLMApiKey(
  config: MnemosConfig["evolution_service"],
  apiKeyOverride?: string,
): string {
  const explicit = apiKeyOverride?.trim();
  if (explicit) return explicit;
  const fromEnv = process.env[config.api_key_env]?.trim();
  if (fromEnv) return fromEnv;
  const fromConfig = config.api_key?.trim();
  if (fromConfig) return fromConfig;
  if (isLocalBaseUrl(config.base_url)) return "ollama";
  return "";
}

/** OpenAI-compatible API adapter (DeepSeek / OpenAI / SiliconFlow / Ollama / etc.) */
export class OpenAICompatibleClient implements LLMPort {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly retryBaseMs: number;
  private usage: LLMUsageStats = {
    calls: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
  };

  constructor(
    config: MnemosConfig["evolution_service"],
    apiKeyOverride?: string,
    opts?: { timeoutMs?: number; retryBaseMs?: number },
  ) {
    this.baseUrl = config.base_url.replace(/\/+$/, "");
    this.model = config.model;
    this.apiKey = resolveLLMApiKey(config, apiKeyOverride);
    this.timeoutMs = opts?.timeoutMs ?? 60_000;
    this.retryBaseMs = opts?.retryBaseMs ?? 500;
  }

  public getUsageStats(): LLMUsageStats {
    return { ...this.usage };
  }

  public async completeJson<T>(messages: LLMMessage[], schema: z.ZodType<T>): Promise<T> {
    if (!this.apiKey) {
      throw new LLMHttpError(
        401,
        "Missing LLM API key. Set the configured api_key_env environment variable.",
      );
    }

    let useResponseFormat = true;
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const bodyPayload: Record<string, unknown> = {
        model: this.model,
        temperature: 0.1,
        messages,
      };
      if (useResponseFormat) {
        bodyPayload.response_format = { type: "json_object" };
      }

      const res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(bodyPayload),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (res.ok) {
        const payload = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: {
            prompt_tokens?: number;
            completion_tokens?: number;
            total_tokens?: number;
          };
        };
        this.usage.calls += 1;
        if (payload.usage) {
          const p = Number(payload.usage.prompt_tokens ?? 0);
          const c = Number(payload.usage.completion_tokens ?? 0);
          const t = Number(payload.usage.total_tokens ?? p + c);
          this.usage.promptTokens += p;
          this.usage.completionTokens += c;
          this.usage.totalTokens += t;
        }
        const rawContent = payload.choices?.[0]?.message?.content ?? "{}";
        return schema.parse(extractJsonObject(rawContent));
      }

      const txt = await res.text();
      if (res.status === 400 && useResponseFormat && /response_format/i.test(txt)) {
        useResponseFormat = false;
        attempt -= 1; // Free downgrade retry without response_format
        continue;
      }

      if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
        await delay(this.retryBaseMs * Math.pow(2, attempt - 1));
        continue;
      }

      throw new LLMHttpError(res.status, `LLM API error (${res.status}): ${txt.slice(0, 300)}`);
    }

    throw new Error("LLM API exhausted all retry attempts.");
  }
}
