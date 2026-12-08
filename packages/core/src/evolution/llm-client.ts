import type { z } from "zod";
import type { MnemosConfig } from "@mnemos/shared";
import type { LLMMessage, LLMPort } from "../ports/index.js";

/** OpenAI-compatible API adapter (DeepSeek / OpenAI / SiliconFlow / Ollama / etc.) */
export class OpenAICompatibleClient implements LLMPort {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly apiKey: string;

  constructor(config: MnemosConfig["evolution_service"], apiKeyOverride?: string) {
    this.baseUrl = config.base_url.replace(/\/+$/, "");
    this.model = config.model;
    this.apiKey = apiKeyOverride ?? process.env[config.api_key_env] ?? "";
  }

  public async completeJson<T>(messages: LLMMessage[], schema: z.ZodType<T>): Promise<T> {
    if (!this.apiKey) {
      throw new Error("Missing LLM API key. Set the configured api_key_env environment variable.");
    }
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        temperature: 0.1,
        response_format: { type: "json_object" },
        messages,
      }),
    });

    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`LLM API error (${res.status}): ${txt.slice(0, 300)}`);
    }

    const payload = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = payload.choices?.[0]?.message?.content ?? "{}";
    const jsonText = rawContent.replace(/^```json\s*|\s*```$/g, "").trim();
    return schema.parse(JSON.parse(jsonText));
  }
}
