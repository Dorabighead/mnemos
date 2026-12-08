import type { z } from "zod";
import type { MnemosConfig } from "@mnemos/shared";
import type { LLMMessage, LLMPort } from "../ports/index.js";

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

/** OpenAI-compatible API adapter (DeepSeek / OpenAI / SiliconFlow / Ollama / etc.) */
export class OpenAICompatibleClient implements LLMPort {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly retryBaseMs: number;

  constructor(
    config: MnemosConfig["evolution_service"],
    apiKeyOverride?: string,
    opts?: { timeoutMs?: number; retryBaseMs?: number },
  ) {
    this.baseUrl = config.base_url.replace(/\/+$/, "");
    this.model = config.model;
    this.apiKey = apiKeyOverride ?? process.env[config.api_key_env] ?? "";
    this.timeoutMs = opts?.timeoutMs ?? 60_000;
    this.retryBaseMs = opts?.retryBaseMs ?? 500;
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
        };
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
